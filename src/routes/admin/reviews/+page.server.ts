import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { requireAdmin, requireAdminCheck, requireReviewer, canAdminCheck, canFraudCheck, requireFraudCheck, isReviewerOnly, reviewerName } from '$lib/server/guards';
import { lapsesFor, LAPSE_FIELD, type Lapse } from '$lib/server/lapse';
import { referredBy } from '$lib/server/referrals';
import { claim, release, clearClaim, holdForChanges, claimProblem, listClaims, CLAIM_HOURS, RESUBMIT_HOURS, MAX_CLAIMS } from '$lib/server/claims';
import { logDecision, reviewStats } from '$lib/server/review-stats';
import { payForReview, reviewEarnings, fraudCheckEarnings, APPROVE_PAY_USD, SEND_BACK_PAY_USD } from '$lib/server/payouts';
import type { UserRow, SubmissionReviewRow, QueuedSubmissionRow } from '$lib/server/database.types';
import { db } from '$lib/server/db';
import {
	listAllHackClubSubmissions,
	listAllReviewsWithSubmissions,
	getOrCreateReview,
	getHackClubSubmission,
	getBalance,
	searchUsers,
	linkSubmissionToUser,
	reopenReview,
	listPriorApprovals
} from '$lib/server/queries';
import {
	syncHackClubSubmissions,
	writeReviewToAirtable,
	writeReversedApprovalToAirtable,
	reversalAirtableNote,
	getJustifications,
	saveJustifications,
	JUSTIFICATION_FIELDS,
	AIRTABLE_GONE,
	foldOverrideJustification
} from '$lib/server/airtable';
import { fetchProjectTimes, formatHours } from '$lib/server/hackatime';
import { alreadyShippedHours, hoursForSubmission, overlapsApprovedShip, shipsFromPriorApprovals, type ApprovedShip } from '$lib/server/ship-hours';
import { submitReview, reverseApprovedReview, reversalConfirmProblem, airtableHoursAfterDecision } from '$lib/server/review';
import { listProjectCheckpoints, unlockedCount } from '$lib/server/checkpoints';
import {
	listQueue,
	getQueued,
	screenshotUrl,
	updateQueuedFields,
	decideQueued,
	sendQueued,
	reopenQueued,
	purgeStalePersonalData,
	setQueuedHardware,
	hackatimeNames
} from '$lib/server/queue';
import { parseSubmissionFields, parseJustifications } from '$lib/server/submission-fields';
import {
	deleteMarks,
	identityNames,
	projectMarkKeys,
	recordFraudAction,
	resolvedMark,
	type ProjectRow
} from '$lib/server/fraud-carry';
import { galwayApprovedHours, hours, text, uuid, oneOf, ValidationError } from '$lib/server/validate';
import {
	needsCheck,
	listApprovalChecks,
	getApprovalCheck,
	holdForCheck,
	takeApprovalCheck,
	restoreApprovalCheck,
	updateHeldCheck,
	heldEditBlock,
	heldFieldProblem,
	airtableResendProblem,
	ApprovalCheckError,
	type ApprovalCheck
} from '$lib/server/approval-checks';
import type { SubmissionStatus } from '$lib/server/database.types';
import type { QueueItem } from '$lib/server/queries';
import { safeUrl } from '$lib/safe-url';
import { telescreenSubjectUrl } from '$lib/server/telescreen';
import {
	approveGalway,
	canReviewGalway,
	galwayDecisionNotes,
	galwayNeedsAirtable,
	galwayStartingHours,
	isGalwayTeamMember,
	pushApprovedGalwayToAirtable,
	syncGalwayHoursToAirtable,
	withGalwayJustification,
	writeGalwayQueue
} from '$lib/server/galway';

const FILTERS = ['hardware', 'pending', 'galway', 'changes_requested', 'approved', 'rejected', 'all', 'stats'] as const;
type Filter = (typeof FILTERS)[number];

const STATUSES = ['pending', 'in_review', 'changes_requested', 'approved', 'rejected'] as const;

export const load: PageServerLoad = async ({ locals, url }) => {
	const viewer = requireReviewer(locals);

	// Pull fresh from Hack Club every time the queue is opened. A failure here
	// (bad/missing AIRTABLE_API_KEY, Airtable unreachable) is surfaced as a
	// clear banner, not a crash and not a silently empty queue.
	let syncError: string | null = null;
	try {
		await syncHackClubSubmissions();
	} catch (e) {
		syncError = e instanceof Error ? e.message : 'Could not sync Hack Club submissions.';
	}

	purgeStalePersonalData().catch((e) => console.error('purgeStalePersonalData', e));

	const { data: myReferred } = await db().from('referral_attributions').select('referred_id').eq('referrer_id', viewer.id);
	const referredByViewer = new Set((myReferred ?? []).map((r) => r.referred_id));

	const [submissions, reviews, queued, flagRows, claims, tickRows, approvalChecks] = await Promise.all([
		listAllHackClubSubmissions(),
		listAllReviewsWithSubmissions(),
		listQueue(),
		db().from('review_flags').select('item_kind, item_key, reason, flagged_at'),
		listClaims(),
		db().from('fraud_ticks').select('item_kind, item_key, checked_by, checked_at'),
		listApprovalChecks()
	]);
	// approvals waiting on an admin's check, by kind:key
	const held = new Map(approvalChecks.map((c) => [`${c.item_kind}:${c.item_key}`, c]));
	// before the fraud-ticks migration nothing is ticked, and the queue still loads
	if (tickRows.error) console.error('fraud_ticks', tickRows.error.message);
	// who's reviewing what, by kind:key
	const claimOf = (kind: string, key: string) => {
		const c = claims.find((x) => x.kind === kind && x.key === key);
		return c ? { by: c.by, mine: c.reviewerId === viewer.id, at: c.claimedAt, held: c.held } : null;
	};
	// approved ships, so an update can be labelled and its hours kept to the new time
	const approvedShipsByUser = new Map<string, ApprovedShip[]>();
	for (const r of reviews) {
		if (r.status !== 'approved') continue;
		const list = approvedShipsByUser.get(r.user_id) ?? [];
		list.push({
			recordId: r.airtable_record_id,
			projects: r.hackatime_projects?.length ? r.hackatime_projects : [r.hackatime_project],
			submittedHours: r.submitted_hours == null ? null : Number(r.submitted_hours),
			approvedHours: Number(r.approved_hours ?? 0)
		});
		approvedShipsByUser.set(r.user_id, list);
	}
	const shipsFor = (userId: string) => approvedShipsByUser.get(userId) ?? [];

	// waiting submissions from before tracked hours were saved: look them up
	// once, so the queue can show which pay the big-project rate. An update
	// stores only the hours since the last approval.
	await Promise.all(
		queued
			.filter((qr) => qr.origin !== 'galway' && qr.status === 'pending' && qr.tracked_hours == null && hackatimeNames(qr).length)
			.map(async (qr) => {
				const times = await fetchProjectTimes(qr.user_id);
				const names = hackatimeNames(qr);
				const picked = (times ?? []).filter((t) => names.includes(t.name));
				if (!picked.length) return;
				const full = Math.round((picked.reduce((sum, t) => sum + t.totalSeconds, 0) / 3600) * 100) / 100;
				qr.tracked_hours = hoursForSubmission(full, shipsFor(qr.user_id), names, qr.airtable_record_id);
				await db().from('submission_queue').update({ tracked_hours: qr.tracked_hours }).eq('id', qr.id);
			})
	);

	// "possible fraud" marks, by kind:key
	const flags = new Map(
		(flagRows.data ?? []).map((f) => [`${f.item_kind}:${f.item_key}`, { reason: f.reason, at: f.flagged_at }])
	);

	// "fraud checked" ticks an admin has given, by kind:key
	const tickerIds = [...new Set((tickRows.data ?? []).map((t) => t.checked_by).filter((id): id is string => !!id))];
	const { data: tickers } = tickerIds.length ? await db().from('users').select('*').in('id', tickerIds) : { data: [] };
	const tickerName = new Map(((tickers ?? []) as UserRow[]).map((u) => [u.id, reviewerName(u)]));
	const ticks = new Map(
		(tickRows.data ?? []).map((t) => [
			`${t.item_kind}:${t.item_key}`,
			{ by: (t.checked_by && tickerName.get(t.checked_by)) || 'an admin', at: t.checked_at }
		])
	);

	const reviewsBySubmission = new Map<string, QueueItem[]>();
	for (const r of reviews) {
		const list = reviewsBySubmission.get(r.airtable_record_id) ?? [];
		list.push(r);
		reviewsBySubmission.set(r.airtable_record_id, list);
	}

	// One queue row per Hack Club submission. A submission with no review yet
	// shows as a synthetic "pending" entry so it appears the moment it's
	// synced — opening it is what actually creates the review row.
	type Row = {
		submission: (typeof submissions)[number];
		review: QueueItem | null;
		status: SubmissionStatus;
	};
	const rows: Row[] = submissions.map((s) => {
		// a submission can in principle carry more than one review (one per
		// project); the queue shows whichever is least settled
		const rs = reviewsBySubmission.get(s.airtable_record_id) ?? [];
		const active =
			rs.find((r) => !['approved', 'rejected'].includes(r.status)) ?? rs[0] ?? null;
		return { submission: s, review: active, status: active?.status ?? 'pending' };
	});

	// One list for everything: submissions already in Hack Club's Airtable
	// ('hc') and ones still waiting in Expedition's own queue ('new'). A
	// queued one that's been sent shows up as its 'hc' row instead.
	type Item = {
		kind: 'hc' | 'new';
		key: string;
		status: SubmissionStatus;
		participant: string;
		project: string | null;
		submittedAt: string | null;
		matched: boolean;
		userId: string | null;
		/** deleted from Hack Club's Airtable: nothing left to review */
		gone: boolean;
		hardware: boolean;
		trackedHours: number | null;
		/** when it last entered the queue, so time spent on changes isn't counted as waiting */
		waitingSince: string | null;
		/** who's reviewing it right now */
		claim: { by: string; mine: boolean; at: string; held: boolean } | null;
		flag: { reason: string | null; at: string } | null;
		/** an admin has checked it for fraud and ticked it off */
		fraudChecked: { by: string; at: string } | null;
		/** approved by a reviewer whose approvals an admin checks first, not sent yet */
		held: boolean;
		/** an earlier ship of this project was already approved */
		update: boolean;
		searchText: string;
		galway: boolean;
		teamMembers: string | null;
	};
	// hardware is ticked on the submission form; a queued submission that's
	// since been sent keeps its flag via its Airtable record id. Anything
	// submitted before the checkbox existed counts as software.
	const projectRows: ProjectRow[] = queued.map((qr) => ({
		id: qr.id,
		userId: qr.user_id,
		names: identityNames(qr),
		airtableRecordId: qr.airtable_record_id
	}));
	const projectMark = <T extends { at: string }>(ownKeys: string[], userId: string | null, names: string[], byKey: Map<string, T>) =>
		resolvedMark(ownKeys, userId, names, projectRows, byKey);
	const marksFor = (ownKeys: string[], userId: string | null, names: string[]) => ({
		flag: projectMark(ownKeys, userId, names, flags),
		fraudChecked: projectMark(ownKeys, userId, names, ticks)
	});
	const linkedRows = (recordId: string) => projectRows.filter((row) => row.airtableRecordId === recordId);
	const hcNames = (recordId: string, reviewProject: string | null, reviewProjects: string[] | null, raw: string | null) => {
		const linked = linkedRows(recordId)[0];
		if (linked?.names.length) return linked.names;
		const named = identityNames({ project_name: reviewProject, hackatime_projects: reviewProjects });
		return named.length ? named : identityNames({ project_name: raw });
	};
	const hardwareByRecord = new Map(
		queued.filter((qr) => qr.airtable_record_id).map((qr) => [qr.airtable_record_id as string, qr.hardware])
	);

	// A queued submission whose approval got as far as creating its Airtable
	// row but didn't finish is still the queued item: hide the half-made
	// Airtable copy, or it shows up twice with an empty review.
	const halfSent = new Set(
		queued.filter((qr) => qr.airtable_record_id && qr.status !== 'sent').map((qr) => qr.airtable_record_id as string)
	);
	const galwayAirtable = new Set(
		queued
			.filter((qr) => qr.origin === 'galway' && qr.airtable_record_id)
			.map((qr) => qr.airtable_record_id as string)
	);

	const items: Item[] = [
		...rows
			.filter(
				(r) =>
					!halfSent.has(r.submission.airtable_record_id) &&
					!r.submission.airtable_record_id.startsWith('galway:') &&
					!galwayAirtable.has(r.submission.airtable_record_id)
			)
			.map((r) => ({
			kind: 'hc' as const,
			key: r.submission.airtable_record_id,
			status: r.status,
			participant:
				[r.submission.first_name, r.submission.last_name].filter(Boolean).join(' ') ||
				r.submission.email ||
				r.submission.owner?.display_name ||
				'Unknown',
			project: r.review?.hackatime_project ?? r.submission.project_names_raw,
			submittedAt: r.submission.airtable_created_at,
			matched: !!r.submission.user_id,
			userId: r.submission.user_id,
			hardware: hardwareByRecord.get(r.submission.airtable_record_id) ?? false,
			// tracked hours, once the review's been opened: shows the big-project pay
			trackedHours: r.review?.submitted_hours ?? null,
			waitingSince: r.submission.airtable_created_at,
			claim: claimOf('hc', r.submission.airtable_record_id),
			gone: r.submission.airtable_status === AIRTABLE_GONE,
			// a flag or fraud tick on this record, on the queue row it was sent
			// from, or on an earlier row of the same project
			...marksFor(
				[`hc:${r.submission.airtable_record_id}`, ...linkedRows(r.submission.airtable_record_id).map((row) => `new:${row.id}`)],
				r.submission.user_id,
				hcNames(r.submission.airtable_record_id, r.review?.hackatime_project ?? null, r.review?.hackatime_projects ?? null, r.submission.project_names_raw)
			),
			held: held.has(`hc:${r.submission.airtable_record_id}`),
			update: overlapsApprovedShip(
				shipsFor(r.submission.user_id ?? ''),
				r.review?.hackatime_projects?.length
					? r.review.hackatime_projects
					: r.review?.hackatime_project
						? [r.review.hackatime_project]
						: [],
				r.submission.airtable_record_id
			),
			galway: false,
			teamMembers: null,
			searchText: [r.submission.first_name, r.submission.last_name, r.submission.email, r.submission.github_username, r.submission.project_names_raw, r.review?.hackatime_project]
				.filter(Boolean)
				.join(' ')
				.toLowerCase()
		})),
		...queued
			.filter((qr) => qr.origin === 'galway' || qr.status !== 'sent')
			.map((qr) => ({
				kind: 'new' as const,
				key: qr.id,
				status: (qr.origin === 'galway' && qr.status === 'sent' ? 'approved' : qr.status) as SubmissionStatus,
				participant: `${qr.first_name} ${qr.last_name}`.trim() || qr.owner?.display_name || 'Unknown',
				project: qr.project_name,
				submittedAt: qr.created_at,
				matched: true,
				userId: qr.user_id,
				gone: false,
				hardware: qr.hardware,
				trackedHours: qr.tracked_hours == null ? null : Number(qr.tracked_hours),
				waitingSince: qr.queued_at ?? qr.created_at,
				claim: claimOf('new', qr.id),
				...marksFor(
					[`new:${qr.id}`, ...(qr.airtable_record_id ? [`hc:${qr.airtable_record_id}`] : [])],
					qr.user_id,
					identityNames(qr)
				),
				held: held.has(`new:${qr.id}`),
				update: overlapsApprovedShip(shipsFor(qr.user_id), hackatimeNames(qr), qr.airtable_record_id),
				galway: qr.origin === 'galway',
				teamMembers: qr.team_members,
				searchText: [qr.first_name, qr.last_name, qr.email, qr.github_username, qr.project_name, qr.team_members]
					.filter(Boolean)
					.join(' ')
					.toLowerCase()
			}))
	]
		// nobody sees (or can open) their own submissions, or those of people they referred
		.filter((i) => i.userId !== viewer.id && !(i.userId && referredByViewer.has(i.userId)))
		.sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? ''));

	const galwayOk = await canReviewGalway(viewer.id);
	const askedNew = url.searchParams.get('new');
	const askedRow = askedNew ? queued.find((qr) => qr.id === askedNew) : undefined;
	if (url.searchParams.get('status') === 'galway' && !galwayOk) error(404, 'Not found');
	if (askedRow?.origin === 'galway' && (!galwayOk || isGalwayTeamMember(viewer, askedRow.team_members))) {
		error(404, 'Not found');
	}

	const galwayItems = items.filter((i) => i.galway && galwayOk && !isGalwayTeamMember(viewer, i.teamMembers));
	const reviewItems = items.filter((i) => !i.galway);

	const isPending = (st: SubmissionStatus) => st === 'pending' || st === 'in_review';
	// waiting for a decision, and still there to decide on (a held one is decided)
	const waiting = (i: Item) => isPending(i.status) && !i.gone && !i.held;
	// what the Pending and Hardware tabs list: those, and approvals waiting on an admin
	const inQueue = (i: Item) => waiting(i) || i.held;

	const trackParam = url.searchParams.get('track');
	// one queue by default; ?track=software|hardware still narrows it for old links
	const track = trackParam === 'hardware' || trackParam === 'software' ? trackParam : 'all';
	const inTrack = (i: Item) => track === 'all' || (track === 'hardware') === i.hardware;
	const trackCounts = {
		software: reviewItems.filter((i) => !i.hardware && waiting(i)).length,
		hardware: reviewItems.filter((i) => i.hardware && waiting(i)).length,
		all: reviewItems.filter((i) => waiting(i)).length
	};
	const trackItems = reviewItems.filter(inTrack);
	const galwayOrdered = [...galwayItems].sort((a, b) => {
		const rank = (i: Item) => (i.status === 'pending' || i.status === 'in_review' ? 0 : 1);
		const byRank = rank(a) - rank(b);
		if (byRank !== 0) return byRank;
		return (a.submittedAt ?? '').localeCompare(b.submittedAt ?? '');
	});

	// hardware waiting for review has its own tab; Pending is software only
	const counts = {
		hardware: trackItems.filter((i) => i.hardware && inQueue(i)).length,
		pending: trackItems.filter((i) => !i.hardware && inQueue(i)).length,
		galway: galwayItems.filter((i) => i.status !== 'approved' && i.status !== 'rejected').length,
		changes_requested: trackItems.filter((i) => i.status === 'changes_requested').length,
		approved: trackItems.filter((i) => i.status === 'approved').length,
		rejected: trackItems.filter((i) => i.status === 'rejected').length,
		all: trackItems.length
	};

	const requested = (url.searchParams.get('status') as Filter | null) ?? 'pending';
	const filter: Filter = askedRow?.origin === 'galway' ? 'galway' : FILTERS.includes(requested) ? requested : 'pending';
	const validFilter = filter;
	const filtered =
		validFilter === 'stats'
			? [] // the Stats tab shows numbers, not a list
			: validFilter === 'galway'
			? galwayOrdered
			: validFilter === 'all'
			? trackItems
			: validFilter === 'hardware'
				? trackItems.filter((i) => i.hardware && inQueue(i))
				: validFilter === 'pending'
					? trackItems.filter((i) => !i.hardware && inQueue(i))
					: trackItems.filter((i) => i.status === validFilter);

	// waiting tabs go oldest first, so whoever submitted first is reviewed first
	const ordered = validFilter === 'pending' || validFilter === 'hardware' ? [...filtered].reverse() : filtered;

	const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
	const searched = q ? ordered.filter((i) => i.searchText.includes(q)) : ordered;

	const newId = url.searchParams.get('new');
	const hcId = url.searchParams.get('submission');
	const selectable = [...reviewItems, ...galwayItems];
	const selectedItem =
		(newId && selectable.find((i) => i.kind === 'new' && i.key === newId)) ||
		(hcId && selectable.find((i) => i.kind === 'hc' && i.key === hcId)) ||
		searched[0] ||
		null;
	const selectedRow =
		selectedItem?.kind === 'hc' ? (rows.find((r) => r.submission.airtable_record_id === selectedItem.key) ?? null) : null;

	// ---- a queued ('new') submission: the editable, not-yet-sent form
	let queuedDetail = null;
	if (selectedItem?.kind === 'new') {
		const row = queued.find((qr) => qr.id === selectedItem.key)!;
		const inPerson = row.origin === 'galway';
		const [times, balance, shot] = await Promise.all([
			inPerson ? Promise.resolve([]) : fetchProjectTimes(row.user_id),
			getBalance(row.user_id),
			screenshotUrl(row.screenshot_path)
		]);
		const projects = (times ?? []).map((t) => ({ name: t.name, tracked: formatHours(t.totalSeconds), seconds: t.totalSeconds }));
		const picked = inPerson ? [] : hackatimeNames(row);
		const matched = projects.filter((p) => picked.includes(p.name));
		const [checkpoints, priorApprovals, history] = await Promise.all([
			Promise.all(picked.map((n) => listProjectCheckpoints(row.user_id, n))).then((l) => l.flat()),
			listPriorApprovals(row.user_id, picked, row.airtable_record_id),
			reviewHistory(row.user_id, picked.length ? picked : [row.project_name], { queueId: row.id, recordId: row.airtable_record_id })
		]);
		const lapses = withOwnerCheck(await lapsesFor(row.justifications?.[LAPSE_FIELD] ?? null), row.hackatime_user_id);
		const hackatimeHours = matched.length
			? Math.round((matched.reduce((sum, p) => sum + p.seconds, 0) / 3600) * 100) / 100
			: null;
		const priorShips = shipsFromPriorApprovals(priorApprovals);
		const shippedHours = alreadyShippedHours(priorShips, picked, row.airtable_record_id);
		const storedJustifications = Object.fromEntries(
			Object.entries(row.justifications ?? {}).filter(([, v]) => v !== null)
		) as Record<string, string | null>;
		queuedDetail = {
			// reviewers never receive addresses; admins see and edit them
			row: viewer.role === 'admin' ? row : { ...row, ...HIDDEN_ADDRESS },
			picked,
			lapses,
			priorApprovals,
			history,
			justifications: inPerson
				? withGalwayJustification(storedJustifications, row.ai_used)
				: {
						'Justification - Hackatime Project Name(s) + Date Range(s)': picked.length
							? picked.join(', ')
							: `None: hardware project "${row.project_name}", hours from its JOURNAL.md`,
						'Justification - Submitter Hackatime ID': row.hackatime_user_id,
						...foldOverrideJustification(storedJustifications)
					},
			screenshot: shot ?? (inPerson ? safeUrl(row.screenshot_url) : null),
			projects,
			hackatimeUnavailable: times === null,
			checkpoints,
			checkpointsUnlocked: matched.reduce((sum, p) => sum + unlockedCount(p.seconds / 3600), 0),
			hackatimeHours,
			shippedHours,
			trackedHours: hoursForSubmission(hackatimeHours, priorShips, picked, row.airtable_record_id),
			balance
		};
		// keep the queue's copy of their hours current
		if (!inPerson && times && queuedDetail.trackedHours !== row.tracked_hours) {
			await db().from('submission_queue').update({ tracked_hours: queuedDetail.trackedHours }).eq('id', row.id);
		}
	}

	let detail: {
		lapses: ReturnType<typeof withOwnerCheck>;
		submission: (typeof submissions)[number];
		gone: boolean;
		review: QueueItem | null;
		hackatimeProjects: { name: string; tracked: string }[];
		suggestedProject: string | null;
		balance: Awaited<ReturnType<typeof getBalance>> | null;
		linkCandidates: Awaited<ReturnType<typeof searchUsers>>;
		checkpoints: Awaited<ReturnType<typeof listProjectCheckpoints>>;
		priorApprovals: Awaited<ReturnType<typeof listPriorApprovals>>;
		history: Awaited<ReturnType<typeof reviewHistory>>;
		justifications: Record<string, string | null> | null;
		justificationsError: string | null;
	} | null = null;

	if (selectedRow) {
		let hackatimeProjects: { name: string; tracked: string }[] = [];
		let balance = null;
		if (selectedRow.submission.user_id) {
			const [times, bal] = await Promise.all([
				fetchProjectTimes(selectedRow.submission.user_id),
				getBalance(selectedRow.submission.user_id)
			]);
			hackatimeProjects = (times ?? []).map((t) => ({
				name: t.name,
				tracked: formatHours(t.totalSeconds)
			}));
			balance = bal;
		}

		// best-effort guess at which live Hackatime project this submission
		// means, from Hack Club's free-text field — the admin confirms it
		const raw = (selectedRow.submission.project_names_raw ?? '').toLowerCase();
		const suggestedProject =
			selectedRow.review?.hackatime_project ??
			hackatimeProjects.find((p) => raw.includes(p.name.toLowerCase()))?.name ??
			null;

		const linkQuery = url.searchParams.get('link_q') ?? '';
		const linkCandidates = !selectedRow.submission.user_id && linkQuery ? await searchUsers(linkQuery) : [];

		const cpProjects = selectedRow.review?.hackatime_projects?.length
			? selectedRow.review.hackatime_projects
			: [selectedRow.review?.hackatime_project ?? suggestedProject].filter((n): n is string => !!n);
		const checkpoints = selectedRow.submission.user_id
			? (await Promise.all(cpProjects.map((n) => listProjectCheckpoints(selectedRow.submission.user_id!, n)))).flat()
			: [];

		const priorApprovals = selectedRow.submission.user_id
			? await listPriorApprovals(selectedRow.submission.user_id, cpProjects, selectedRow.submission.airtable_record_id)
			: [];
		const history = selectedRow.submission.user_id
			? await reviewHistory(selectedRow.submission.user_id, cpProjects, { recordId: selectedRow.submission.airtable_record_id })
			: [];

		let justifications: Record<string, string | null> | null = null;
		let justificationsError: string | null = null;
		try {
			if (selectedRow.submission.airtable_status === AIRTABLE_GONE) {
				justificationsError = "This submission isn't in Hack Club's Airtable any more (it was deleted there).";
			} else {
				justifications = await getJustifications(selectedRow.submission.airtable_record_id);
			}
		} catch (e) {
			justificationsError = e instanceof Error ? e.message : "Couldn't read it from Airtable.";
		}

		const lapses = withOwnerCheck(await lapsesFor(justifications?.[LAPSE_FIELD] ?? null), selectedRow.submission.hackatime_user_id);
		detail = {
			lapses,
			submission: selectedRow.submission,
			gone: selectedRow.submission.airtable_status === AIRTABLE_GONE,
			review: selectedRow.review,
			justifications,
			justificationsError,
			checkpoints,
			priorApprovals,
			history,
			hackatimeProjects,
			suggestedProject,
			balance,
			linkCandidates
		};
	}

	// Slack id (or, failing that, the numeric Hackatime id) only leaves the
	// server as a Telescreen URL, and only for someone who can fraud-check.
	const telescreenUrl = canFraudCheck(viewer)
		? telescreenSubjectUrl({
				slackId: await slackIdFor(selectedItem?.userId ?? null),
				hackatimeUserId:
					selectedItem?.kind === 'new'
						? (queued.find((qr) => qr.id === selectedItem.key)?.hackatime_user_id ?? null)
						: (selectedRow?.submission.hackatime_user_id ?? null)
			})
		: null;

	return {
		queue: searched.map(({ searchText: _s, teamMembers: _t, ...i }) => i),
		canReviewGalway: galwayOk,
		galwayUnpushed: queued.filter((qr) => galwayNeedsAirtable(qr)).length,
		selected: selectedItem ? { kind: selectedItem.kind, key: selectedItem.key } : null,
		// the selected one is waiting and the viewer may need to claim it first
		selectedWaiting: selectedItem ? waiting(selectedItem) : false,
		selectedClaim: selectedItem?.claim ?? null,
		myClaims: claims.filter(
			(c) =>
				c.reviewerId === viewer.id &&
				!c.held &&
				(galwayOk || !(c.kind === 'new' && items.some((i) => i.galway && i.key === c.key)))
		).length,
		claimRules: { hours: CLAIM_HOURS, resubmitHours: RESUBMIT_HOURS, max: MAX_CLAIMS },
		selectedFlag: selectedItem?.flag ?? null,
		selectedFraudCheck: selectedItem?.fraudChecked ?? null,
		selectedHold: selectedItem ? await holdDetail(held.get(`${selectedItem.kind}:${selectedItem.key}`)) : null,
		track,
		trackCounts,
		// input names keep their position in the full list; hidden fields just aren't shown
		justificationFields: JUSTIFICATION_FIELDS.map((f, i) => ({ input: `just_${i}`, name: f.name, label: f.label, rows: f.rows, hidden: 'hidden' in f && f.hidden }))
			.filter((f) => !f.hidden)
			.map(({ hidden: _h, ...f }) => f),
		queuedDetail,
		isAdmin: viewer.role === 'admin',
		canFraudCheck: canFraudCheck(viewer),
		// this hold, and only this hold: an admin, or a checker who did not approve it
		canActOnHold: selectedItem
			? (() => {
					const check = held.get(`${selectedItem.kind}:${selectedItem.key}`);
					return !!check && canAdminCheck(viewer) && (viewer.role === 'admin' || check.approved_by !== viewer.id);
				})()
			: false,
		// this reviewer's approvals wait for an admin before going to Hack Club
		needsCheck: needsCheck(viewer),
		airtableError: url.searchParams.get('airtable_error'),
		reversed: url.searchParams.get('reversed') === '1',
		reviewerName: reviewerName(viewer),
		earnings: isReviewerOnly(viewer)
			? { ...(await reviewEarnings(viewer.id)), approve: APPROVE_PAY_USD, sendBack: SEND_BACK_PAY_USD, cash: viewer.review_pay === 'cash' }
			: null,
		fraudChecks: canFraudCheck(viewer) ? await fraudCheckEarnings(viewer.id) : null,
		filter: validFilter,
		// reviewers and admins alike: the queue, how reviewing's going, the leaderboard
		stats:
			validFilter === 'stats'
				? await reviewStats(reviewItems, viewer.id).catch((e) => {
						console.error('reviewStats', e);
						return null;
					})
				: null,
		counts,
		search: q,
		linkQuery: url.searchParams.get('link_q') ?? '',
		detail,
		syncError,
		telescreenUrl
	};
};

/** The builder's Slack id, from the Hack Club Auth claim stored at sign-in. */
async function slackIdFor(userId: string | null): Promise<string | null> {
	if (!userId) return null;
	const { data, error } = await db().from('users').select('slack_id').eq('id', userId).maybeSingle();
	if (error) throw new Error(`Could not read Slack id: ${error.message}`);
	return data?.slack_id ?? null;
}

/** A held approval as an admin's check shows it: who approved it, and what with. */
async function holdDetail(check: ApprovalCheck | undefined) {
	if (!check) return null;
	const approver = await userById(check.approved_by);
	return {
		approvedBy: approver ? reviewerName(approver) : 'a reviewer',
		hours: check.approved_hours,
		trackedHours: check.tracked_hours,
		feedback: check.participant_feedback,
		notes: check.internal_notes,
		heldAt: check.held_at
	};
}

/** Back to the same tab once a decision's made, so the next one is selected. */
function nextInTab(requestUrl: string): string {
	const url = new URL(requestUrl);
	const qs = new URLSearchParams();
	for (const k of ['status', 'q', 'track']) if (url.searchParams.get(k)) qs.set(k, url.searchParams.get(k)!);
	return `/admin/reviews${qs.toString() ? `?${qs}` : ''}`;
}

/** Tracked hours for the Hackatime projects on a submission. Null when Hackatime can't be reached. */
async function trackedHoursFor(userId: string, names: string[]): Promise<number | null> {
	const times = await fetchProjectTimes(userId);
	const matched = (times ?? []).filter((t) => names.includes(t.name));
	const missing = times ? names.filter((n) => !times.some((t) => t.name === n)) : [];
	if (missing.length) throw new ValidationError(`"${missing[0]}" isn't in their Hackatime`, 'project');
	if (!matched.length) return null;
	return Math.round((matched.reduce((sum, t) => sum + t.totalSeconds, 0) / 3600) * 100) / 100;
}

/** Can't release your own decision, your own project, or someone you referred. */
async function checkProblem(admin: UserRow, check: ApprovalCheck): Promise<string | null> {
	if (admin.role !== 'admin' && check.approved_by === admin.id) return "You can't check your own decision.";
	const owner =
		check.item_kind === 'new'
			? (await getQueued(check.item_key).catch(() => null))?.user_id
			: (await getHackClubSubmission(check.item_key).catch(() => null))?.user_id;
	if (owner && (owner === admin.id || (await referredBy(admin.id, owner)))) {
		return "You can't check your own project or someone you referred.";
	}
	return null;
}

async function userById(id: string): Promise<UserRow | null> {
	const { data } = await db().from('users').select('*').eq('id', id).maybeSingle();
	return (data as UserRow | null) ?? null;
}

/**
 * Every earlier decision on this person's same project(s), from both review
 * paths, newest first: so a reviewer sees what was asked last time and by whom.
 */
async function reviewHistory(userId: string, names: string[], exclude: { queueId?: string; recordId?: string | null }) {
	const wanted = new Set(names.map((n) => n.toLowerCase()));
	const overlaps = (list: string[]) => list.some((n) => wanted.has(n.toLowerCase()));
	const [queue, reviews] = await Promise.all([
		db()
			.from('submission_queue')
			.select('id, project_name, hackatime_projects, hardware, status, approved_hours, participant_feedback, reviewer_id, reviewed_at, created_at, airtable_record_id')
			.eq('user_id', userId),
		db()
			.from('submission_reviews')
			.select('airtable_record_id, hackatime_project, hackatime_projects, status, approved_hours, participant_feedback, reviewer_id, reviewed_at, created_at')
			.eq('user_id', userId)
	]);
	const queueRows = (queue.data ?? []).filter(
		(r) => r.id !== exclude.queueId && r.status !== 'pending' && overlaps(hackatimeNames(r as QueuedSubmissionRow).length ? hackatimeNames(r as QueuedSubmissionRow) : [r.project_name])
	);
	const sentRecords = new Set((queue.data ?? []).map((r) => r.airtable_record_id).filter(Boolean));
	const reviewRows = (reviews.data ?? []).filter(
		(r) =>
			r.airtable_record_id !== exclude.recordId &&
			!sentRecords.has(r.airtable_record_id) &&
			r.status !== 'pending' &&
			r.status !== 'in_review' &&
			overlaps(r.hackatime_projects?.length ? r.hackatime_projects : [r.hackatime_project])
	);
	const reviewerIds = [...new Set([...queueRows, ...reviewRows].map((r) => r.reviewer_id).filter((x): x is string => !!x))];
	const { data: who } = reviewerIds.length ? await db().from('users').select('*').in('id', reviewerIds) : { data: [] };
	const nameOf = new Map(((who ?? []) as UserRow[]).map((u) => [u.id, reviewerName(u)]));
	return [
		...queueRows.map((r) => ({
			at: r.reviewed_at ?? r.created_at,
			project: r.project_name,
			status: r.status === 'sent' ? 'approved' : r.status,
			hours: r.approved_hours === null ? null : Number(r.approved_hours),
			feedback: r.participant_feedback,
			reviewer: r.reviewer_id ? (nameOf.get(r.reviewer_id) ?? 'Former reviewer') : null
		})),
		...reviewRows.map((r) => ({
			at: r.reviewed_at ?? r.created_at,
			project: r.hackatime_projects?.length ? r.hackatime_projects.join(' + ') : r.hackatime_project,
			status: r.status as string,
			hours: r.approved_hours === null ? null : Number(r.approved_hours),
			feedback: r.participant_feedback,
			reviewer: r.reviewer_id ? (nameOf.get(r.reviewer_id) ?? 'Former reviewer') : null
		}))
	].sort((a, b) => b.at.localeCompare(a.at));
}

/** Mark timelapses recorded by a different Hackatime account than the submitter's. */
function withOwnerCheck(lapses: Lapse[], submitterHackatimeId: string | null) {
	return lapses.map((l) => ({
		...l,
		someoneElse: l.ok && !!l.ownerHackatimeId && !!submitterHackatimeId && l.ownerHackatimeId !== submitterHackatimeId
	}));
}

const ADDRESS_FIELDS = ['address_line1', 'address_line2', 'city', 'state', 'zip', 'country'] as const;
const HIDDEN_ADDRESS = Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, null])) as Record<(typeof ADDRESS_FIELDS)[number], null>;

/**
 * Reviewers' forms have no address fields (they never see them), so the
 * stored address is filled back in before parsing: it still reaches Hack
 * Club, and a reviewer can't change it.
 */
function keepStoredAddress(form: FormData, reviewer: UserRow, row: QueuedSubmissionRow) {
	if (reviewer.role === 'admin') return;
	for (const f of ADDRESS_FIELDS) form.set(f, row[f] ?? '');
}

/** "[Reviewed by Shadow]" at the top of private notes, once, for non-admin reviewers. */
function shadowNotes(reviewer: UserRow, notes: string | null): string | null {
	if (!isReviewerOnly(reviewer)) return notes;
	const tag = `[Reviewed by ${reviewerName(reviewer)}]`;
	if (notes?.includes(tag)) return notes;
	return notes ? `${tag}\n${notes}` : tag;
}

/** Nobody reviews their own project. */
async function ownsRecord(userId: string, recordId: string): Promise<boolean> {
	const { data } = await db().from('hackclub_submissions').select('user_id').eq('airtable_record_id', recordId).maybeSingle();
	return data?.user_id === userId;
}

/** A Hack Club submission with no decision yet: claims apply to it. */
async function hcWaiting(recordId: string): Promise<boolean> {
	const { data } = await db()
		.from('submission_reviews')
		.select('status')
		.eq('airtable_record_id', recordId)
		.order('created_at', { ascending: false })
		.limit(1)
		.maybeSingle();
	return !data || data.status === 'pending' || data.status === 'in_review';
}

/** Hours still approved on this Airtable row, after a reversal has landed. */
async function hoursStillApproved(recordId: string): Promise<number> {
	const { data, error } = await db()
		.from('submission_reviews')
		.select('approved_hours')
		.eq('airtable_record_id', recordId)
		.eq('status', 'approved');
	if (error) throw new Error(error.message);
	return Math.round((data ?? []).reduce((sum, row) => sum + Number(row.approved_hours ?? 0), 0) * 100) / 100;
}

async function galwayDenied(
	viewer: UserRow,
	row: QueuedSubmissionRow | null
): Promise<{ status: number; message: string } | null> {
	if (!row || row.origin !== 'galway') return null;
	if (!(await canReviewGalway(viewer.id)) || isGalwayTeamMember(viewer, row.team_members) || row.user_id === viewer.id) {
		return { status: 404, message: 'Not found' };
	}
	if (await referredBy(viewer.id, row.user_id)) return { status: 403, message: "You can't review someone you referred." };
	return null;
}

export const actions: Actions = {
	/** Take a waiting submission so nobody else reviews it at the same time. */
	claim: async ({ request, locals }) => {
		const reviewer = requireReviewer(locals);
		const form = await request.formData();
		const kind = form.get('kind') === 'hc' ? 'hc' : 'new';
		const key = String(form.get('key') ?? '');
		if (!key || key.length > 64) return fail(400, { claimMessage: 'Invalid submission.' });
		if (kind === 'new') {
			const denied = await galwayDenied(reviewer, await getQueued(key).catch(() => null));
			if (denied) return fail(denied.status, { claimMessage: denied.message });
		}
		const problem = await claim(reviewer, kind, key);
		if (problem) return fail(409, { claimMessage: problem });
		return { claimed: true };
	},

	/** Give a claim back: your own, or (admins) anyone's. */
	unclaim: async ({ request, locals }) => {
		const user = requireReviewer(locals);
		const form = await request.formData();
		const kind = form.get('kind') === 'hc' ? 'hc' : 'new';
		const key = String(form.get('key') ?? '');
		if (!key || key.length > 64) return fail(400, { claimMessage: 'Invalid submission.' });
		if (kind === 'new') {
			const denied = await galwayDenied(user, await getQueued(key).catch(() => null));
			if (denied) return fail(denied.status, { claimMessage: denied.message });
		}
		await release(user, kind, key);
		return { released: true };
	},

	/** Edit Hack Club's justification fields on a submission that's already in their Airtable. */
	saveJustification: async ({ request, locals }) => {
		const reviewer = requireReviewer(locals);
		const form = await request.formData();
		try {
			const recordId = text(form.get('airtable_record_id'), 'Submission', { max: 200, required: true })!;
			if (!/^rec[A-Za-z0-9]{10,20}$/.test(recordId)) return fail(400, { justMessage: 'Invalid submission.' });
			if (await ownsRecord(reviewer.id, recordId)) return fail(403, { justMessage: "You can't review your own project." });
			// Justifications are written straight to Airtable. A checker must not
			// do that while the approval is still held; releasing the check is
			// the only publish path.
			if ((await getApprovalCheck('hc', recordId).catch(() => null)) && reviewer.role !== 'admin') {
				return fail(403, { justMessage: "This one's waiting on an admin's check." });
			}
			if (await hcWaiting(recordId)) {
				const problem = await claimProblem(reviewer, 'hc', recordId);
				if (problem) return fail(403, { justMessage: problem });
			}
			await saveJustifications(recordId, parseJustifications(form));
			return { justSaved: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { justMessage: e.message });
			console.error('saveJustification', e);
			return fail(502, { justMessage: "Airtable didn't accept that. Nothing changed, so you can try again." });
		}
	},

	/** Queued (not yet sent) submission: rejected / needs changes -> back to waiting. */
	reopenNew: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		let id: string;
		try {
			id = uuid(form.get('id')?.toString(), 'submission');
			const row = await getQueued(id);
			const denied = await galwayDenied(admin, row);
			if (denied) return fail(denied.status, { message: denied.message });
			if (row?.origin === 'galway') {
				const problem = await writeGalwayQueue({
					reviewerId: admin.id,
					id,
					status: 'pending',
					aiUsed: row.ai_used,
					internalNotes: row.internal_notes,
					participantFeedback: row.participant_feedback,
					justifications: withGalwayJustification(row.justifications, row.ai_used),
					codeUrl: row.code_url,
					playableUrl: row.playable_url,
					description: row.description,
					approvedHours: galwayStartingHours(row.approved_hours),
					reopen: true
				});
				if (problem) return fail(409, { message: problem });
				redirect(303, `/admin/reviews?status=galway&new=${id}`);
			}
			await reopenQueued(id);
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
		redirect(303, `/admin/reviews?status=pending&new=${id}`);
	},

	/**
	 * Queued (not yet sent) submission. One form, four buttons: save edits and
	 * leave it waiting, ask for changes, reject, or approve — which sends it to
	 * Hack Club's Airtable and credits the hours.
	 */
	/**
	 * Saves whatever's been typed into a review as you go, without deciding
	 * anything, so it's there when anyone (you, or another reviewer) opens it
	 * later. Never changes the status; a half-typed field that doesn't parse
	 * yet is just left out until it does.
	 */
	autosave: async ({ request, locals }) => {
		const reviewer = requireReviewer(locals);
		const form = await request.formData();
		const hoursRaw = String(form.get('approved_hours') ?? '').trim();
		let approvedHours: number | null = null;
		if (hoursRaw) {
			try {
				approvedHours = hours(hoursRaw, 'Approved hours');
			} catch {
				approvedHours = null;
			}
		}
		const notes = text(form.get('internal_notes'), 'Notes', { max: 4000 });
		const feedback = text(form.get('participant_feedback'), 'Feedback', { max: 4000 });
		const kind = form.get('kind');

		if (kind === 'new') {
			let id: string;
			try {
				id = uuid(form.get('id')?.toString(), 'submission');
			} catch {
				return fail(400, { autosave: 'Invalid submission' });
			}
			const row = await getQueued(id);
			if (!row || (row.status === 'sent' && row.origin !== 'galway')) return fail(409, { autosave: 'Already sent' });
			if (row.origin === 'galway' && row.status === 'sent') return fail(409, { autosave: 'Already approved' });
			const denied = await galwayDenied(reviewer, row);
			if (denied) return fail(denied.status, { autosave: denied.message });
			if (row.origin === 'galway') {
				const held = await getApprovalCheck('new', id).catch(() => null);
				const heldBlock = heldEditBlock(reviewer, held, true);
				if (heldBlock) return fail(409, { autosave: heldBlock });
				if (row.status === 'pending' && !held) {
					const problem = await claimProblem(reviewer, 'new', id);
					if (problem) return fail(403, { autosave: 'Not claimed' });
				}
				const aiUsed = form.get('ai_used') === 'yes';
				let nextHours = galwayStartingHours(row.approved_hours);
				if (hoursRaw) {
					try {
						nextHours = galwayApprovedHours(hoursRaw, 'Approved hours');
					} catch {
						nextHours = galwayStartingHours(row.approved_hours);
					}
				}
				if (held && feedback) {
					try {
						await updateHeldCheck(reviewer, 'new', id, {
							approved_hours: nextHours,
							tracked_hours: held.tracked_hours,
							internal_notes: notes,
							participant_feedback: feedback
						});
					} catch (e) {
						return fail(409, { autosave: e instanceof Error ? e.message : "Couldn't update the check" });
					}
				}
				const code = text(form.get('code_url'), 'Code link', { max: 500 });
				const demo = text(form.get('playable_url'), 'Demo link', { max: 500 });
				const description = text(form.get('description'), 'Description', { max: 4000 });
				const problem = await writeGalwayQueue({
					reviewerId: reviewer.id,
					id,
					status: null,
					aiUsed,
					internalNotes: notes,
					participantFeedback: feedback,
					justifications: withGalwayJustification(parseJustifications(form), aiUsed),
					codeUrl: code && safeUrl(code) ? code : row.code_url,
					playableUrl: demo && safeUrl(demo) ? demo : row.playable_url,
					description: description && description.trim().length >= 20 ? description : row.description,
					approvedHours: nextHours
				});
				if (problem) return fail(500, { autosave: problem });
				return { autosaved: new Date().toISOString() };
			}
			if (row.user_id === reviewer.id) return fail(403, { autosave: "You can't review your own project" });
			if (await referredBy(reviewer.id, row.user_id)) return fail(403, { autosave: "You can't review someone you referred." });
			const held = await getApprovalCheck('new', id).catch(() => null);
			const heldBlock = heldEditBlock(reviewer, held, true);
			if (heldBlock) return fail(409, { autosave: heldBlock });
			// a held one is already decided by the reviewer; an admin edits it without claiming
			if (row.status === 'pending' && !held) {
				const problem = await claimProblem(reviewer, 'new', id);
				if (problem) return fail(403, { autosave: 'Not claimed' });
			}
			keepStoredAddress(form, reviewer, row);
			let fields: ReturnType<typeof parseSubmissionFields> | null = null;
			try {
				fields = parseSubmissionFields(form);
			} catch (e) {
				// an admin's edit is about to be what gets sent, so a half-typed field stops the save
				if (held) return fail(400, { autosave: e instanceof ValidationError ? e.message : 'Check the fields' });
				fields = null; // mid-edit; the review parts still save
			}
			if (held) {
				const problem = heldFieldProblem(approvedHours, feedback);
				if (problem) return fail(400, { autosave: problem });
				if (!fields) return fail(400, { autosave: 'Check the fields' });
			}
			let tracked = held?.tracked_hours ?? null;
			let projectsChanged = false;
			if (held && fields) {
				const next = fields.hackatime_projects;
				const prev = hackatimeNames(row);
				projectsChanged = next.length !== prev.length || next.some((n) => !prev.includes(n));
				if (projectsChanged) {
					try {
						const full = await trackedHoursFor(row.user_id, next);
						tracked = hoursForSubmission(
							full,
							shipsFromPriorApprovals(await listPriorApprovals(row.user_id, next, row.airtable_record_id)),
							next,
							row.airtable_record_id
						);
					} catch (e) {
						if (e instanceof ValidationError) return fail(400, { autosave: e.message });
						throw e;
					}
				}
			}
			// The hold update is the authorization check. It has to succeed before
			// the queue row changes, or a refused referral would already be saved.
			if (held) {
				try {
					await updateHeldCheck(reviewer, 'new', id, {
						approved_hours: approvedHours!,
						tracked_hours: tracked,
						internal_notes: notes,
						participant_feedback: feedback!
					});
				} catch (e) {
					return fail(409, { autosave: e instanceof Error ? e.message : "Couldn't update the check" });
				}
			}
			const { error } = await db()
				.from('submission_queue')
				.update({
					...(fields ?? {}),
					approved_hours: approvedHours,
					internal_notes: notes,
					participant_feedback: feedback,
					justifications: parseJustifications(form),
					...(projectsChanged ? { tracked_hours: tracked } : {})
				})
				.eq('id', id)
				.neq('status', 'sent');
			if (error) return fail(500, { autosave: error.message });
			return { autosaved: new Date().toISOString() };
		}

		if (kind === 'hc') {
			const recordId = String(form.get('airtable_record_id') ?? '');
			if (!/^rec[A-Za-z0-9]{10,20}$/.test(recordId)) return fail(400, { autosave: 'Invalid submission' });
			const linked = await getHackClubSubmission(recordId);
			if (!linked?.user_id) return fail(400, { autosave: 'Link it to an account first' });
			if (linked.airtable_status === AIRTABLE_GONE) return fail(409, { autosave: 'Gone from Airtable' });
			if (linked.user_id === reviewer.id) return fail(403, { autosave: "You can't review your own project" });
			if (await referredBy(reviewer.id, linked.user_id)) return fail(403, { autosave: "You can't review someone you referred." });
			const held = await getApprovalCheck('hc', recordId).catch(() => null);
			const heldBlock = heldEditBlock(reviewer, held, true);
			if (heldBlock) return fail(409, { autosave: heldBlock });
			const project = String(form.get('hackatime_project') ?? '').trim();
			const { data: existing } = await db()
				.from('submission_reviews')
				.select('id, status')
				.eq('airtable_record_id', recordId)
				.order('created_at', { ascending: false })
				.limit(1)
				.maybeSingle();
			if ((!existing || existing.status === 'pending' || existing.status === 'in_review') && !held) {
				const problem = await claimProblem(reviewer, 'hc', recordId);
				if (problem) return fail(403, { autosave: 'Not claimed' });
			}
			let reviewId = existing?.id;
			if (reviewId && existing && existing.status !== 'pending' && existing.status !== 'in_review') {
				return fail(409, { autosave: 'Already decided' });
			}
			let tracked = held?.tracked_hours ?? null;
			if (held) {
				const problem = heldFieldProblem(approvedHours, feedback);
				if (problem) return fail(400, { autosave: problem });
				if (!project) return fail(400, { autosave: 'Pick the Hackatime project.' });
				if (project !== held.hackatime_project) {
					try {
						tracked = await trackedHoursFor(linked.user_id, [project]);
					} catch (e) {
						if (e instanceof ValidationError) return fail(400, { autosave: e.message });
						throw e;
					}
				}
				try {
					await updateHeldCheck(reviewer, 'hc', recordId, {
						approved_hours: approvedHours!,
						tracked_hours: tracked,
						hackatime_project: project,
						internal_notes: notes,
						participant_feedback: feedback!
					});
				} catch (e) {
					return fail(409, { autosave: e instanceof Error ? e.message : "Couldn't update the check" });
				}
			}
			if (!reviewId) {
				if (!project) return fail(400, { autosave: 'Pick the Hackatime project first' });
				reviewId = (await getOrCreateReview(recordId, linked.user_id, project, null)).id;
			}
			const { error } = await db()
				.from('submission_reviews')
				.update({
					approved_hours: approvedHours,
					internal_notes: notes,
					participant_feedback: feedback,
					...(project ? { hackatime_project: project } : {}),
					...(held && project !== held.hackatime_project ? { submitted_hours: tracked } : {})
				})
				.eq('id', reviewId)
				.in('status', ['pending', 'in_review']);
			if (error) return fail(500, { autosave: error.message });
			return { autosaved: new Date().toISOString() };
		}
		return fail(400, { autosave: 'Unknown submission' });
	},

	/** Write an approved review's hours and feedback to Hack Club's Airtable again. */
	resendAirtable: async ({ request, locals }) => {
		requireReviewer(locals);
		const form = await request.formData();
		const recordId = String(form.get('airtable_record_id') ?? '');
		if (!/^rec[A-Za-z0-9]{10,20}$/.test(recordId)) return fail(400, { airtableResend: 'Invalid submission.' });
		const submission = await getHackClubSubmission(recordId);
		if (!submission) return fail(404, { airtableResend: 'Submission not found.' });
		const { data: review } = await db()
			.from('submission_reviews')
			.select('*')
			.eq('airtable_record_id', recordId)
			.order('updated_at', { ascending: false })
			.limit(1)
			.maybeSingle();
		if (!review) return fail(404, { airtableResend: "There's no review to send yet." });
		let held = false;
		try {
			held = !!(await getApprovalCheck('hc', recordId));
		} catch {
			return fail(503, { airtableResend: "Couldn't confirm this review is clear to send. Nothing was written." });
		}
		const resendProblem = airtableResendProblem(review.status, held);
		if (resendProblem) return fail(409, { airtableResend: resendProblem });
		let reviewedBy: string | null = null;
		if (review.reviewer_id) {
			const { data: who } = await db().from('users').select('*').eq('id', review.reviewer_id).maybeSingle();
			if (who && isReviewerOnly(who as UserRow)) reviewedBy = reviewerName(who as UserRow);
		}
		try {
			await writeReviewToAirtable(review as SubmissionReviewRow, submission, reviewedBy);
			return { airtableResent: true };
		} catch (e) {
			return fail(502, { airtableResend: e instanceof Error ? e.message : 'unknown error' });
		}
	},

	/**
	 * Admin's check: yes. Sends the held approval to Hack Club exactly as if
	 * the reviewer's Approve had gone straight through: Airtable, hours, their pay.
	 */
	clearCheck: async ({ request, locals }) => {
		const admin = requireAdminCheck(locals);
		const form = await request.formData();
		let airtableError: { recordId: string; message: string } | null = null;
		try {
			const kind = oneOf(form.get('kind'), ['hc', 'new'] as const, 'Kind');
			const key = text(form.get('key'), 'Submission', { max: 64, required: true })!;
			const peek = await getApprovalCheck(kind, key);
			if (!peek) return fail(409, { message: 'Someone has already dealt with this one.' });
			const problem = await checkProblem(admin, peek);
			if (problem) return fail(403, { message: problem });
			const approver = await userById(peek.approved_by);
			if (!approver) return fail(409, { message: "Whoever approved this one isn't around any more. Send it back and review it again." });

			const check = await takeApprovalCheck(admin, kind, key);
			if (!check) return fail(409, { message: 'Someone has already dealt with this one.' });

			if (kind === 'new') {
				const row = await getQueued(key);
				if (!row) return fail(404, { message: 'That submission no longer exists.' });
				const denied = await galwayDenied(admin, row);
				if (denied) {
					await restoreApprovalCheck(admin, check);
					return fail(denied.status, { message: denied.message });
				}
				if (row.origin === 'galway') {
					const approvedHours = galwayStartingHours(check.approved_hours);
					const result = await approveGalway({
						row,
						reviewer: approver,
						aiUsed: row.ai_used,
						internalNotes: check.internal_notes,
						participantFeedback: check.participant_feedback,
						justifications: withGalwayJustification(row.justifications, row.ai_used),
						codeUrl: row.code_url,
						playableUrl: row.playable_url,
						description: row.description,
						approvedHours
					});
					if (!result.ok) {
						await restoreApprovalCheck(admin, check);
						return fail(502, { message: result.message });
					}
					await logDecision({
						kind: 'new',
						key,
						reviewerId: approver.id,
						decision: 'approved',
						approvedHours,
						trackedHours: null,
						hardware: false,
						waitingSince: row.queued_at ?? row.created_at
					});
					await payForReview(approver, 'new', key, row.project_name, true, check.held_at, true).catch((e) => console.error('payForReview', e));
					redirect(303, `/admin/reviews?status=galway`);
				}
				// The check stores the hours this submission covers. On an update that
				// is only the new time, so the review snapshot is re-read from
				// Hackatime: the cumulative total, which the next update subtracts.
				let snapshot = check.tracked_hours;
				const names = hackatimeNames(row);
				if (names.length && (await listPriorApprovals(row.user_id, names, row.airtable_record_id)).length) {
					try {
						const live = await trackedHoursFor(row.user_id, names);
						if (live !== null) snapshot = live;
					} catch (e) {
						if (!(e instanceof ValidationError)) throw e;
					}
				}
				const result = await sendQueued({
					id: key,
					reviewer: approver,
					approvedHours: check.approved_hours,
					internalNotes: check.internal_notes,
					participantFeedback: check.participant_feedback,
					submittedHours: snapshot
				});
				if (!result.ok) {
					await restoreApprovalCheck(admin, check);
					return fail(502, { message: result.message });
				}
				await logDecision({ kind: 'hc', key: result.airtableRecordId, reviewerId: approver.id, decision: 'approved', approvedHours: check.approved_hours, trackedHours: check.tracked_hours, hardware: row.hardware, waitingSince: row.queued_at ?? row.created_at });
				await payForReview(approver, 'new', key, row.project_name, true, check.held_at, true).catch((e) => console.error('payForReview', e));
				if (result.airtableError) airtableError = { recordId: result.airtableRecordId, message: result.airtableError };
			} else {
				const linked = await getHackClubSubmission(key);
				if (!linked?.user_id || !check.hackatime_project) {
					await restoreApprovalCheck(admin, check);
					return fail(409, { message: "This submission isn't linked to an account any more." });
				}
				const review = await getOrCreateReview(key, linked.user_id, check.hackatime_project, check.tracked_hours);
				const result = await submitReview({
					reviewId: review.id,
					reviewerId: approver.id,
					status: 'approved',
					approvedHours: check.approved_hours,
					internalNotes: check.internal_notes,
					participantFeedback: check.participant_feedback,
					submittedHours: check.tracked_hours
				});
				if (!result.ok) {
					await restoreApprovalCheck(admin, check);
					return fail(409, { message: result.message });
				}
				await logDecision({ kind: 'hc', key, reviewerId: approver.id, decision: 'approved', approvedHours: check.approved_hours, trackedHours: check.tracked_hours, waitingSince: linked.airtable_created_at });
				await payForReview(approver, 'hc', key, check.hackatime_project, true, check.held_at, true).catch((e) => console.error('payForReview', e));
				try {
					await writeReviewToAirtable(
						{
							...review,
							status: 'approved',
							approved_hours: check.approved_hours,
							submitted_hours: check.tracked_hours ?? review.submitted_hours,
							internal_notes: check.internal_notes,
							participant_feedback: check.participant_feedback,
							reviewer_id: approver.id,
							reviewed_at: new Date().toISOString()
						},
						linked,
						isReviewerOnly(approver) ? reviewerName(approver) : null
					);
				} catch (e) {
					airtableError = { recordId: key, message: e instanceof Error ? e.message : 'unknown error' };
				}
			}
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			if (e instanceof ApprovalCheckError) return fail(e.status, { message: e.message });
			throw e;
		}
		// approved and credited, but Hack Club's fields didn't take: open it with the resend button
		if (airtableError) {
			redirect(303, `/admin/reviews?status=approved&submission=${airtableError.recordId}&airtable_error=${encodeURIComponent(airtableError.message.slice(0, 300))}`);
		}
		redirect(303, nextInTab(request.url));
	},

	/** Admin's check: no. Back in the queue for a fresh review; nothing was sent. */
	sendBackCheck: async ({ request, locals }) => {
		const admin = requireAdminCheck(locals);
		const form = await request.formData();
		try {
			const kind = oneOf(form.get('kind'), ['hc', 'new'] as const, 'Kind');
			const key = text(form.get('key'), 'Submission', { max: 64, required: true })!;
			if (kind === 'new') {
				const denied = await galwayDenied(admin, await getQueued(key).catch(() => null));
				if (denied) return fail(denied.status, { message: denied.message });
			}
			const peek = await getApprovalCheck(kind, key);
			if (!peek) return fail(409, { message: 'Someone has already dealt with this one.' });
			const problem = await checkProblem(admin, peek);
			if (problem) return fail(403, { message: problem });
			if (!(await takeApprovalCheck(admin, kind, key))) return fail(409, { message: 'Someone has already dealt with this one.' });
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			if (e instanceof ApprovalCheckError) return fail(e.status, { message: e.message });
			throw e;
		}
		redirect(303, nextInTab(request.url));
	},

	/** Tick a submission off as checked for fraud, or untick it. Admins, and reviewers given can_fraud_check. */
	fraudTick: async ({ request, locals }) => {
		const actor = requireFraudCheck(locals);
		const form = await request.formData();
		try {
			const kind = oneOf(form.get('kind'), ['hc', 'new'] as const, 'Kind');
			const key = text(form.get('key'), 'Submission', { max: 64, required: true })!;
			const queued = kind === 'new' ? await getQueued(key).catch(() => null) : null;
			if (kind === 'new') {
				const denied = await galwayDenied(actor, queued);
				if (denied) return fail(denied.status, { message: denied.message });
			}
			if (actor.role !== 'admin') {
				const owner = kind === 'new' ? queued?.user_id : (await getHackClubSubmission(key).catch(() => null))?.user_id;
				if (!owner) return fail(404, { message: 'Not found' });
				if (owner === actor.id || (await referredBy(actor.id, owner))) {
					return fail(403, { message: "You can't mark your own project or someone you referred." });
				}
			}
			if (form.get('on') === 'yes') {
				const { error } = await db()
					.from('fraud_ticks')
					.upsert({ item_kind: kind, item_key: key, checked_by: actor.id, checked_at: new Date().toISOString() }, { onConflict: 'item_kind,item_key' });
				if (error) throw new Error(error.message);
				await recordFraudAction('fraud_tick', actor.id, `${kind}:${key}`, null);
			} else {
				// The tick may live on an earlier row of the same project. Clear
				// every one, or the queue still shows that older check.
				const keys = await projectMarkKeys(kind, key);
				await deleteMarks('fraud_ticks', keys);
				const also = keys.filter((k) => !(k.kind === kind && k.key === key)).map((k) => `${k.kind}:${k.key}`);
				await recordFraudAction('fraud_untick', actor.id, `${kind}:${key}`, also.length ? `also cleared ${also.join(', ')}` : null);
			}
			return { fraudTicked: form.get('on') === 'yes' };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	/** Mark a submission as possible fraud (or clear the mark). */
	flag: async ({ request, locals }) => {
		const admin = requireReviewer(locals);
		const form = await request.formData();
		try {
			const kind = oneOf(form.get('kind'), ['hc', 'new'] as const, 'Kind');
			const key = text(form.get('key'), 'Submission', { max: 64, required: true })!;
			// whose work it is, so nobody flags (or clears a flag on) their own or a friend's
			const queued = kind === 'new' ? await getQueued(key).catch(() => null) : null;
			if (kind === 'new') {
				const denied = await galwayDenied(admin, queued);
				if (denied) return fail(denied.status, { message: denied.message });
			}
			const owner = kind === 'new' ? queued?.user_id : (await getHackClubSubmission(key).catch(() => null))?.user_id;
			if (owner && (owner === admin.id || (await referredBy(admin.id, owner)))) {
				return fail(403, { message: "You can't flag your own project or someone you referred." });
			}
			if (form.get('on') !== 'yes' && admin.role !== 'admin') {
				return fail(403, { message: 'Only an admin can remove a fraud flag.' });
			}
			if (form.get('on') === 'yes') {
				const { error } = await db()
					.from('review_flags')
					.upsert(
						{
							item_kind: kind,
							item_key: key,
							reason: text(form.get('reason'), 'Reason', { max: 500 }),
							flagged_by: admin.id,
							flagged_at: new Date().toISOString()
						},
						{ onConflict: 'item_kind,item_key' }
					);
				if (error) throw new Error(error.message);
			} else {
				await deleteMarks('review_flags', await projectMarkKeys(kind, key));
			}
			return { flagged: form.get('on') === 'yes' };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	/** Just the Hardware tick, saved on its own as soon as it changes. */
	setHardware: async ({ request, locals }) => {
		const reviewer = requireReviewer(locals);
		const form = await request.formData();
		try {
			const id = uuid(form.get('id')?.toString(), 'submission');
			const queued = await getQueued(id);
			const denied = await galwayDenied(reviewer, queued);
			if (denied) return fail(denied.status, { message: denied.message });
			if (queued?.origin === 'galway') return fail(400, { message: 'Galway projects are not sorted as hardware.' });
			if (queued?.user_id === reviewer.id) return fail(403, { message: "You can't review your own project." });
			if (queued && (await referredBy(reviewer.id, queued.user_id))) return fail(403, { message: "You can't review someone you referred." });
			const heldBlock = heldEditBlock(reviewer, await getApprovalCheck('new', id).catch(() => null), true);
			if (heldBlock) return fail(403, { message: heldBlock });
			await setQueuedHardware(id, form.get('hardware') === 'yes');
			return { hardwareSaved: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	/**
	 * Push already-approved Galway projects that still have no real Airtable
	 * record. Safe to retry: a stored rec… id is reused, and Expedition hours
	 * are never credited.
	 */
	pushGalwayAirtable: async ({ locals }) => {
		const admin = requireAdmin(locals);
		if (!(await canReviewGalway(admin.id))) return fail(404, { message: 'Not found' });
		const result = await pushApprovedGalwayToAirtable(admin);
		if (result.errors.length) {
			return fail(502, {
				message: `Pushed ${result.pushed}. ${result.errors.slice(0, 5).join(' ')}`
			});
		}
		return { galwayPushed: result.pushed, galwaySkipped: result.skipped };
	},

	/**
	 * An approved Galway project: change the hours, the AI tick, or both.
	 * Expedition hours are not credited. If the project is already in
	 * Airtable, the new amount is written there.
	 */
	saveGalwayHours: async ({ request, locals }) => {
		const reviewer = requireReviewer(locals);
		const form = await request.formData();
		try {
			const id = uuid(form.get('id')?.toString(), 'submission');
			const row = await getQueued(id);
			if (!row || row.origin !== 'galway') return fail(404, { message: 'That submission no longer exists.' });
			if (row.status !== 'sent') return fail(409, { message: 'Approve it from the review form first.' });
			const denied = await galwayDenied(reviewer, row);
			if (denied) return fail(denied.status, { message: denied.message });
			if (needsCheck(reviewer)) {
				return fail(403, { message: 'An admin has to check changes to hours on an approved Galway project.' });
			}
			const aiUsed = form.get('ai_used') === 'yes';
			const approvedHours = galwayApprovedHours(form.get('approved_hours'), 'Approved hours');
			const problem = await writeGalwayQueue({
				reviewerId: reviewer.id,
				id,
				status: null,
				aiUsed,
				internalNotes: row.internal_notes,
				participantFeedback: row.participant_feedback,
				justifications: withGalwayJustification(row.justifications, aiUsed),
				codeUrl: row.code_url,
				playableUrl: row.playable_url,
				description: row.description,
				approvedHours
			});
			if (problem) return fail(409, { message: problem });
			const updated = await getQueued(id);
			if (updated) {
				const airtableProblem = await syncGalwayHoursToAirtable(updated, reviewer, approvedHours);
				if (airtableProblem) return fail(502, { message: airtableProblem });
			}
			return { saved: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	saveNew: async ({ request, locals, url }) => {
		const reviewer = requireReviewer(locals);
		const form = await request.formData();

		let id: string;
		try {
			id = uuid(form.get('id')?.toString(), 'submission');
			const row = await getQueued(id);
			if (!row) return fail(404, { message: 'That submission no longer exists.' });
			if (row.status === 'sent') {
				return fail(409, {
					message: row.origin === 'galway' ? 'This one is already approved.' : 'This one has already been sent to Hack Club.'
				});
			}
			const galwayBlock = await galwayDenied(reviewer, row);
			if (galwayBlock) return fail(galwayBlock.status, { message: galwayBlock.message });
			if (row.user_id === reviewer.id) return fail(403, { message: "You can't review your own project." });
			if (await referredBy(reviewer.id, row.user_id)) return fail(403, { message: "You can't review someone you referred." });
			const heldCheck = await getApprovalCheck('new', id).catch(() => null);
			// reviewers stay locked once it's waiting on a check; a checker may still edit the fields
			const heldBlock = heldEditBlock(reviewer, heldCheck, true);
			if (heldBlock) return fail(409, { message: heldBlock });
			if (row.status === 'pending' && !heldCheck) {
				const problem = await claimProblem(reviewer, 'new', id);
				if (problem) return fail(403, { message: problem });
			}
			if (row.origin === 'galway') {
				const aiUsed = form.get('ai_used') === 'yes';
				const approvedHours = galwayApprovedHours(form.get('approved_hours'), 'Approved hours');
				const decision = oneOf(form.get('decision'), ['draft', 'approve', 'changes_requested', 'rejected'] as const, 'Decision');
				const feedback = text(form.get('participant_feedback'), 'Feedback', { max: 4000 });
				const typedNotes = text(form.get('internal_notes'), 'Private notes', { max: 4000 });
				const internalNotes = decision === 'draft' ? typedNotes : shadowNotes(reviewer, galwayDecisionNotes(aiUsed, typedNotes));
				if (decision !== 'draft' && !feedback) {
					return fail(400, {
						message: decision === 'approve' ? 'Write them some feedback before approving. It’s the message they get.' : 'Give them some feedback to act on.'
					});
				}
				if (heldCheck && decision !== 'draft') return fail(409, { message: "This one's waiting on an admin's check." });
				const code = text(form.get('code_url'), 'Code link', { max: 2000 }) || row.code_url;
				const demo = text(form.get('playable_url'), 'Demo link', { max: 2000 }) || row.playable_url;
				const description = text(form.get('description'), 'Description', { max: 4000 }) || row.description;
				if (!safeUrl(code) || !safeUrl(demo)) return fail(400, { message: 'Code and demo need to be http(s) links.' });
				if (description.trim().length < 20) return fail(400, { message: 'Description needs at least 20 characters.' });
				const justifications = withGalwayJustification(parseJustifications(form), aiUsed);
				const fields = {
					reviewerId: reviewer.id,
					id,
					aiUsed,
					internalNotes,
					participantFeedback: feedback,
					justifications,
					codeUrl: code,
					playableUrl: demo,
					description,
					approvedHours
				};
				if (decision === 'approve' && needsCheck(reviewer)) {
					const problem = await writeGalwayQueue({ ...fields, status: null });
					if (problem) return fail(409, { message: problem });
					await holdForCheck({
						item_kind: 'new',
						item_key: id,
						approved_by: reviewer.id,
						approved_hours: approvedHours,
						tracked_hours: null,
						hackatime_project: null,
						internal_notes: internalNotes,
						participant_feedback: feedback!
					});
					await clearClaim('new', id);
					redirect(303, nextInTab(request.url));
				} else if (decision === 'approve') {
					const result = await approveGalway({
						row,
						reviewer,
						aiUsed,
						internalNotes,
						participantFeedback: feedback!,
						justifications,
						codeUrl: code,
						playableUrl: demo,
						description,
						approvedHours
					});
					if (!result.ok) return fail(502, { message: result.message });
					await clearClaim('new', id);
					await logDecision({
						kind: 'new',
						key: id,
						reviewerId: reviewer.id,
						decision: 'approved',
						approvedHours,
						trackedHours: null,
						hardware: false,
						waitingSince: row.queued_at ?? row.created_at
					});
				} else {
					const problem = await writeGalwayQueue({ ...fields, status: decision === 'draft' ? null : decision });
					if (problem) return fail(409, { message: problem });
					if (decision === 'changes_requested') await holdForChanges(reviewer, 'new', id);
					else if (decision !== 'draft') await clearClaim('new', id);
					if (decision !== 'draft') {
						await logDecision({
							kind: 'new',
							key: id,
							reviewerId: reviewer.id,
							decision,
							approvedHours: null,
							trackedHours: null,
							hardware: false,
							waitingSince: row.queued_at ?? row.created_at
						});
					}
				}
				if (decision === 'draft') return { saved: true };
				await payForReview(reviewer, 'new', id, row.project_name, row.status === 'pending', row.updated_at, decision === 'approve').catch((e) =>
					console.error('payForReview', e)
				);
				redirect(303, nextInTab(request.url));
			}
			keepStoredAddress(form, reviewer, row);

			const decision = oneOf(
				form.get('decision'),
				['draft', 'approve', 'changes_requested', 'rejected'] as const,
				'Decision'
			);
			const fields = parseSubmissionFields(form);

			const times = await fetchProjectTimes(row.user_id);
			const matched = (times ?? []).filter((t) => fields.hackatime_projects.includes(t.name));
			// hackatimeHours is the cumulative total, stored on the review so the
			// next update can subtract it. trackedHours is what this submission
			// covers: that total, minus hours already approved on these projects.
			const hackatimeHours = matched.length
				? Math.round((matched.reduce((sum, t) => sum + t.totalSeconds, 0) / 3600) * 100) / 100
				: null;
			const priorShips = shipsFromPriorApprovals(
				await listPriorApprovals(row.user_id, fields.hackatime_projects, row.airtable_record_id)
			);
			const trackedHours = hoursForSubmission(hackatimeHours, priorShips, fields.hackatime_projects, row.airtable_record_id);
			const missing = times ? fields.hackatime_projects.filter((n) => !times.some((t) => t.name === n)) : [];
			if (missing.length) {
				throw new ValidationError(`"${missing[0]}" isn't in their Hackatime`, 'project');
			}

			const approvedRaw = form.get('approved_hours');
			const approvedHours =
				typeof approvedRaw === 'string' && approvedRaw.trim() ? hours(approvedRaw, 'Approved hours') : null;
			const typedNotes = text(form.get('internal_notes'), 'Private notes', { max: 4000 });
			// a shadow reviewer's decision is marked as theirs; drafts stay as typed
			const internalNotes = decision === 'draft' ? typedNotes : shadowNotes(reviewer, typedNotes);
			const feedback = text(form.get('participant_feedback'), 'Feedback', { max: 4000 });

			if (decision === 'approve' && approvedHours === null) {
				return fail(400, { message: 'Set how many hours to approve before sending it.' });
			}
			if (decision !== 'draft' && !feedback) {
				return fail(400, {
					message: decision === 'approve' ? 'Write them some feedback before approving. It’s the message they get.' : 'Give them some feedback to act on.'
				});
			}
			// the check buttons send it; saving here only updates the fields the admin is looking at
			if (heldCheck && decision !== 'draft') {
				return fail(409, { message: "This one's waiting on an admin's check." });
			}
			if (heldCheck) {
				const problem = heldFieldProblem(approvedHours, feedback);
				if (problem) return fail(400, { message: problem });
				try {
					await updateHeldCheck(reviewer, 'new', id, {
						approved_hours: approvedHours!,
						tracked_hours: trackedHours === null ? heldCheck.tracked_hours : Math.round(trackedHours * 100) / 100,
						internal_notes: internalNotes,
						participant_feedback: feedback!
					});
				} catch (e) {
					return fail(409, { message: e instanceof Error ? e.message : "Couldn't update the check." });
				}
			}

			await updateQueuedFields(id, fields, parseJustifications(form));

			if (decision === 'approve' && needsCheck(reviewer)) {
				// an admin checks this reviewer's approvals: nothing goes to Hack Club
				// and nobody is paid until they say yes
				await decideQueued(id, reviewer.id, 'pending', approvedHours, internalNotes, feedback);
				await holdForCheck({
					item_kind: 'new',
					item_key: id,
					approved_by: reviewer.id,
					approved_hours: approvedHours!,
					tracked_hours: trackedHours === null ? null : Math.round(trackedHours * 100) / 100,
					hackatime_project: null,
					internal_notes: internalNotes,
					participant_feedback: feedback!
				});
				await clearClaim('new', id);
				redirect(303, nextInTab(request.url));
			} else if (decision === 'approve') {
				const result = await sendQueued({
					id,
					reviewer,
					approvedHours: approvedHours!,
					internalNotes,
					participantFeedback: feedback,
					submittedHours: hackatimeHours
				});
				if (!result.ok) return fail(502, { message: result.message });
				await clearClaim('new', id);
				// once sent it's a Hack Club submission, which is how approvals are counted
				await logDecision({ kind: 'hc', key: result.airtableRecordId, reviewerId: reviewer.id, decision: 'approved', approvedHours, trackedHours, hardware: row.hardware, waitingSince: row.queued_at ?? row.created_at });
				if (result.airtableError) {
					// approved and credited, but Hack Club's fields didn't take: open it
					// so the error and the resend button are right there
					await payForReview(reviewer, 'new', id, fields.project_name, row.status === 'pending', row.updated_at, decision === 'approve').catch((e) =>
						console.error('payForReview', e)
					);
					redirect(
						303,
						`/admin/reviews?status=approved&submission=${result.airtableRecordId}&airtable_error=${encodeURIComponent(result.airtableError.slice(0, 300))}`
					);
				}
			} else {
				await decideQueued(
					id,
					reviewer.id,
					decision === 'draft' ? 'pending' : decision,
					approvedHours,
					internalNotes,
					feedback
				);
				// needs changes: the resubmission comes back to whoever asked for them
				if (decision === 'changes_requested') await holdForChanges(reviewer, 'new', id);
				else if (decision !== 'draft') await clearClaim('new', id);
				if (decision !== 'draft') {
					await logDecision({ kind: 'new', key: id, reviewerId: reviewer.id, decision, approvedHours: null, trackedHours, hardware: row.hardware, waitingSince: row.queued_at ?? row.created_at });
				}
			}

			if (decision === 'draft') return { saved: true };
			// non-admin reviewers earn hours for each submission they decide
			await payForReview(reviewer, 'new', id, fields.project_name, row.status === 'pending', row.updated_at, decision === 'approve').catch((e) =>
				console.error('payForReview', e)
			);
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message, field: e.field });
			throw e;
		}

		// decided: move on to the next one in the same tab
		const qs = new URLSearchParams();
		if (url.searchParams.get('status')) qs.set('status', url.searchParams.get('status')!);
		if (url.searchParams.get('q')) qs.set('q', url.searchParams.get('q')!);
		if (url.searchParams.get('track')) qs.set('track', url.searchParams.get('track')!);
		redirect(303, `/admin/reviews${qs.toString() ? `?${qs}` : ''}`);
	},

	/** A rejected review back into the pending queue. Approved reviews use `reverse`. */
	reopen: async ({ request, locals, url }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		let submission = '';
		try {
			const reviewId = uuid(form.get('review_id')?.toString(), 'review');
			submission = text(form.get('airtable_record_id'), 'Submission', { max: 200, required: true })!;
			const result = await reopenReview(reviewId, admin.id);
			if (!result.ok) return fail(409, { message: result.message });
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
		redirect(303, `/admin/reviews?status=pending&submission=${encodeURIComponent(submission)}${url.searchParams.get('q') ? `&q=${encodeURIComponent(url.searchParams.get('q')!)}` : ''}`);
	},

	/**
	 * Pull an approved review back to pending. Admin only, and only after the
	 * confirm checkbox. Hours come off in Postgres first; Airtable is updated
	 * after that commit, same as an approval.
	 */
	reverse: async ({ request, locals, url }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		let submission = '';
		let airtableError: string | null = null;
		try {
			const confirmProblem = reversalConfirmProblem(form.get('confirm'));
			if (confirmProblem) return fail(400, { reverseMessage: confirmProblem });
			const reviewId = uuid(form.get('review_id')?.toString(), 'review');
			submission = text(form.get('airtable_record_id'), 'Submission', { max: 200, required: true })!;
			const reason = text(form.get('reason'), 'Reason', { max: 500, required: true })!;
			const { data: row, error } = await db()
				.from('submission_reviews')
				.select('id, airtable_record_id, status')
				.eq('id', reviewId)
				.maybeSingle();
			if (error) return fail(500, { reverseMessage: error.message });
			if (!row || row.airtable_record_id !== submission) return fail(404, { reverseMessage: 'Review not found.' });
			if (row.status !== 'approved') return fail(409, { reverseMessage: 'Only an approved review can be reversed.' });

			let galwayQueue: QueuedSubmissionRow | null = null;
			if (submission.startsWith('galway:')) {
				galwayQueue = await getQueued(submission.slice('galway:'.length));
				const denied = await galwayDenied(admin, galwayQueue);
				if (denied) return fail(denied.status, { reverseMessage: denied.message });
			}

			const result = await reverseApprovedReview(reviewId, admin.id, reason);
			if (!result.ok) return fail(409, { reverseMessage: result.message });

			if (galwayQueue) {
				const queueId = galwayQueue.id;
				if (galwayQueue.origin === 'galway' && galwayQueue.status === 'sent') {
					const problem = await writeGalwayQueue({
						reviewerId: admin.id,
						id: queueId,
						status: 'pending',
						aiUsed: galwayQueue.ai_used,
						internalNotes: galwayQueue.internal_notes,
						participantFeedback: galwayQueue.participant_feedback,
						justifications: withGalwayJustification(galwayQueue.justifications, galwayQueue.ai_used),
						codeUrl: galwayQueue.code_url,
						playableUrl: galwayQueue.playable_url,
						description: galwayQueue.description,
						approvedHours: galwayStartingHours(galwayQueue.approved_hours),
						reopen: true
					});
					if (problem) return fail(409, { reverseMessage: problem });
				}
				redirect(303, `/admin/reviews?status=galway&new=${queueId}&reversed=1`);
			}

			try {
				await writeReversedApprovalToAirtable(submission, reversalAirtableNote(reason), await hoursStillApproved(submission));
			} catch (e) {
				airtableError = e instanceof Error ? e.message : 'unknown error';
			}
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { reverseMessage: e.message });
			throw e;
		}
		const qs = new URLSearchParams();
		qs.set('status', 'pending');
		qs.set('submission', submission);
		qs.set('reversed', '1');
		if (airtableError) qs.set('airtable_error', airtableError.slice(0, 300));
		if (url.searchParams.get('q')) qs.set('q', url.searchParams.get('q')!);
		redirect(303, `/admin/reviews?${qs}`);
	},

	/** Retry the Airtable half of a reversal. Does not touch the ledger again. */
	clearReversedAirtable: async ({ request, locals, url }) => {
		requireAdmin(locals);
		const form = await request.formData();
		let submission = '';
		try {
			submission = text(form.get('airtable_record_id'), 'Submission', { max: 200, required: true })!;
			if (!/^rec[A-Za-z0-9]{10,20}$/.test(submission)) return fail(400, { reverseAirtable: 'Invalid submission.' });
			await writeReversedApprovalToAirtable(
				submission,
				'Approval reversed. This submission is not approved.',
				await hoursStillApproved(submission)
			);
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { reverseAirtable: e.message });
			return fail(502, { reverseAirtable: e instanceof Error ? e.message : 'unknown error' });
		}
		const qs = new URLSearchParams();
		qs.set('status', 'pending');
		qs.set('submission', submission);
		qs.set('reversed', '1');
		if (url.searchParams.get('q')) qs.set('q', url.searchParams.get('q')!);
		redirect(303, `/admin/reviews?${qs}`);
	},

	/**
	 * Manually attach a submission to an Expedition account when Hack Club's
	 * form never captured (or never matched) the submitter's Hackatime ID.
	 * Stays attached across future resyncs — see `syncHackClubSubmissions`.
	 */
	link: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		try {
			const airtableRecordId = text(form.get('airtable_record_id'), 'Submission', {
				max: 200,
				required: true
			})!;
			const userId = uuid(form.get('user_id')?.toString(), 'account');
			await linkSubmissionToUser(airtableRecordId, userId);
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message, field: e.field });
			throw e;
		}

		const url = new URL(request.url);
		const qs = new URLSearchParams();
		if (url.searchParams.get('status')) qs.set('status', url.searchParams.get('status')!);
		if (url.searchParams.get('q')) qs.set('q', url.searchParams.get('q')!);
		if (url.searchParams.get('track')) qs.set('track', url.searchParams.get('track')!);
		qs.set('submission', form.get('airtable_record_id')!.toString());
		redirect(303, `/admin/reviews?${qs}`);
	},

	/**
	 * One action for every button (Save Review / Approve / Needs Changes /
	 * Reject) — they differ only in which `status` they submit. On a final
	 * decision (anything but pending), this redirects to the bare filtered
	 * queue URL rather than back to this item, so the next pending submission
	 * is selected automatically.
	 */
	save: async ({ request, locals }) => {
		const reviewer = requireReviewer(locals);
		const form = await request.formData();

		try {
			const airtableRecordId = text(form.get('airtable_record_id'), 'Submission', {
				max: 200,
				required: true
			})!;
			const hackatimeProject = text(form.get('hackatime_project'), 'Project', {
				max: 200,
				required: true
			})!;
			const status = oneOf<SubmissionStatus>(form.get('status'), STATUSES, 'Status');
			const approvedHours =
				form.get('approved_hours') && String(form.get('approved_hours')).trim() !== ''
					? hours(form.get('approved_hours'), 'Approved hours')
					: null;
			const typedNotes = text(form.get('internal_notes'), 'Internal notes', { max: 4000 });
			const internalNotes =
				status === 'pending' || status === 'in_review' ? typedNotes : shadowNotes(reviewer, typedNotes);
			const participantFeedback = text(form.get('participant_feedback'), 'Feedback', {
				max: 4000
			});
			// whose hours these are comes from the submission itself, never the form
			const linked = await getHackClubSubmission(airtableRecordId);
			if (linked?.airtable_status === AIRTABLE_GONE) {
				return fail(409, { message: "This submission was deleted from Hack Club's Airtable, so there's nothing to review." });
			}
			if (!linked?.user_id) return fail(400, { message: 'Link this submission to an account first.' });
			const userId = linked.user_id;
			const heldCheck = await getApprovalCheck('hc', airtableRecordId).catch(() => null);
			// reviewers stay locked; a checker can still save the fields. Approve / reject stay on the check buttons.
			const savingFields = status === 'pending' || status === 'in_review';
			const heldBlock = heldEditBlock(reviewer, heldCheck, savingFields);
			if (heldBlock) return fail(409, { message: heldBlock });
			if (userId === reviewer.id) return fail(403, { message: "You can't review your own project." });
			if (await referredBy(reviewer.id, userId)) return fail(403, { message: "You can't review someone you referred." });

			if (status !== 'pending' && status !== 'in_review' && !participantFeedback) {
				return fail(400, { message: 'Give the participant some feedback to act on.' });
			}

			// live snapshot of tracked hours for this project, refreshed on every save
			const times = await fetchProjectTimes(userId);
			const match = times?.find((t) => t.name === hackatimeProject);
			const submittedHours = match ? match.totalSeconds / 3600 : null;

			if (heldCheck) {
				const problem = heldFieldProblem(approvedHours, participantFeedback);
				if (problem) return fail(400, { message: problem });
				if (hackatimeProject !== heldCheck.hackatime_project && times && !match) {
					throw new ValidationError(`"${hackatimeProject}" isn't in their Hackatime`, 'hackatime_project');
				}
				const { data: open, error: openError } = await db()
					.from('submission_reviews')
					.select('id')
					.eq('airtable_record_id', airtableRecordId)
					.in('status', ['pending', 'in_review'])
					.order('created_at', { ascending: false })
					.limit(1)
					.maybeSingle();
				if (openError) return fail(500, { message: openError.message });
				if (!open) return fail(409, { message: 'This review is no longer open.' });
				const tracked =
					hackatimeProject !== heldCheck.hackatime_project && match
						? Math.round((match.totalSeconds / 3600) * 100) / 100
						: submittedHours === null
							? heldCheck.tracked_hours
							: Math.round(submittedHours * 100) / 100;
				try {
					await updateHeldCheck(reviewer, 'hc', airtableRecordId, {
						approved_hours: approvedHours!,
						tracked_hours: tracked,
						hackatime_project: hackatimeProject,
						internal_notes: internalNotes,
						participant_feedback: participantFeedback!
					});
				} catch (e) {
					return fail(409, { message: e instanceof Error ? e.message : "Couldn't update the check." });
				}
				const { error: updateError } = await db()
					.from('submission_reviews')
					.update({
						approved_hours: approvedHours,
						internal_notes: internalNotes,
						participant_feedback: participantFeedback,
						hackatime_project: hackatimeProject,
						submitted_hours: tracked
					})
					.eq('id', open.id)
					.in('status', ['pending', 'in_review']);
				if (updateError) return fail(500, { message: updateError.message });
				// stays in review until the admin uses the check buttons, so nothing is sent or credited here
				return { saved: true };
			}

			const review = await getOrCreateReview(
				airtableRecordId,
				userId,
				hackatimeProject,
				submittedHours
			);
			if (review.status === 'pending' || review.status === 'in_review') {
				const problem = await claimProblem(reviewer, 'hc', airtableRecordId);
				if (problem) return fail(403, { message: problem });
			}

			// an admin checks this reviewer's approvals: saved as in review and held
			const toCheck = status === 'approved' && needsCheck(reviewer);
			if (toCheck && (approvedHours === null || approvedHours <= 0)) {
				return fail(400, { message: 'Set how many hours to approve before sending it.' });
			}

			const result = await submitReview({
				reviewId: review.id,
				reviewerId: reviewer.id,
				status: toCheck ? 'in_review' : status,
				approvedHours,
				internalNotes,
				participantFeedback,
				submittedHours
			});

			if (!result.ok) return fail(409, { message: result.message });
			if (toCheck) {
				// nothing written to Airtable, no hours, nobody paid until an admin says yes
				await holdForCheck({
					item_kind: 'hc',
					item_key: airtableRecordId,
					approved_by: reviewer.id,
					approved_hours: approvedHours!,
					tracked_hours: submittedHours === null ? null : Math.round(submittedHours * 100) / 100,
					hackatime_project: hackatimeProject,
					internal_notes: internalNotes,
					participant_feedback: participantFeedback!
				});
				await clearClaim('hc', airtableRecordId);
				redirect(303, nextInTab(request.url));
			}
			if (status === 'changes_requested') await holdForChanges(reviewer, 'hc', airtableRecordId);
			else if (status !== 'pending' && status !== 'in_review') await clearClaim('hc', airtableRecordId);
			if (status === 'approved' || status === 'changes_requested' || status === 'rejected') {
				await logDecision({ kind: 'hc', key: airtableRecordId, reviewerId: reviewer.id, decision: status, approvedHours, trackedHours: submittedHours, waitingSince: linked.airtable_created_at });
			}
			if (status !== 'pending' && status !== 'in_review') {
				await payForReview(
					reviewer,
					'hc',
					airtableRecordId,
					hackatimeProject,
					review.status === 'pending' || review.status === 'in_review',
					review.updated_at,
					status === 'approved'
				).catch((e) => console.error('payForReview', e));
			}

			// Write to Airtable server-side, after the ledger transaction is
			// committed — never before, and never with the token anywhere near
			// the client. Built from what's already in scope rather than
			// re-reading the row back — everything needed is right here.
			try {
				const submission = await getHackClubSubmission(airtableRecordId);
				await writeReviewToAirtable(
					{
						id: review.id,
						airtable_record_id: airtableRecordId,
						user_id: userId,
						hackatime_project: hackatimeProject,
						hackatime_projects: review.hackatime_projects,
						submitted_hours: submittedHours ?? review.submitted_hours,
						// matches review_hackclub_submission()'s own
						// coalesce(p_approved_hours, approved_hours): a draft value
						// persists even while still pending, not only on approval
						approved_hours: await airtableHoursAfterDecision(
							review.id,
							status,
							approvedHours,
							review.approved_hours
						),
						status,
						internal_notes: internalNotes,
						participant_feedback: participantFeedback,
						reviewer_id: status !== 'pending' ? reviewer.id : review.reviewer_id,
						reviewed_at: status !== 'pending' ? new Date().toISOString() : review.reviewed_at,
						created_at: review.created_at,
						updated_at: new Date().toISOString()
					},
					submission,
					isReviewerOnly(reviewer) && status !== 'pending' && status !== 'in_review' ? reviewerName(reviewer) : null
				);
			} catch (e) {
				// The review is already saved and the hours (if any) already
				// credited — an Airtable write failure here is surfaced but
				// must not roll back or block that.
				return fail(502, {
					message:
						'Saved, but could not write to Airtable: ' +
						(e instanceof Error ? e.message : 'unknown error')
				});
			}
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message, field: e.field });
			throw e;
		}

		const url = new URL(request.url);
		const qs = new URLSearchParams();
		if (url.searchParams.get('status')) qs.set('status', url.searchParams.get('status')!);
		if (url.searchParams.get('q')) qs.set('q', url.searchParams.get('q')!);
		if (url.searchParams.get('track')) qs.set('track', url.searchParams.get('track')!);
		redirect(303, `/admin/reviews${qs.toString() ? `?${qs}` : ''}`);
	}
};

