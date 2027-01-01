import { error, fail, isHttpError, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { BannedError, BANNED_MESSAGE, requireUnbanned } from '$lib/server/ban';
import { requireUser } from '$lib/server/guards';
import { connectionStatus, fetchProjectTimes, formatHours, fetchHackatimeProfile } from '$lib/server/hackatime';
import {
	listHackClubSubmissions,
	listOwnReviews,
	listConnectedProjects,
	connectProject,
	listPriorApprovals
} from '$lib/server/queries';
import { ValidationError, normalizeScreenshot, text } from '$lib/server/validate';
import type { UserRow } from '$lib/server/database.types';
import { parseSubmissionFields } from '$lib/server/submission-fields';
import { queueSubmission, listOwnQueued, getOwnForResubmit, resubmitQueued } from '$lib/server/queue';
import { alreadyShippedHours, hoursForSubmission, unshippedHours, type ApprovedShip } from '$lib/server/ship-hours';
import { notifySubmission } from '$lib/server/notify';
import { normaliseLapseLinks, LAPSE_FIELD } from '$lib/server/lapse';
import { SUBMISSIONS_CLOSED_MESSAGE, resubmitWindowClosedMessage, submissionsClosedFor } from '$lib/closing';
import {
	ResubmitWindowClosedError,
	SubmissionsClosedError,
	allowSubmissionWrite,
	queueResubmitWindow,
	resubmitWindowClosedFail,
	selectedProjectsResubmitWindow,
	selectedProjectsSentBack,
	submissionsClosedFail
} from '$lib/server/submission-close';

const EMPTY_DEFAULTS = {
	firstName: '',
	lastName: '',
	email: '',
	githubUsername: '',
	birthday: '',
	addressLine1: '',
	addressLine2: '',
	city: '',
	state: '',
	zip: '',
	country: ''
};

function blockedSubmitPage(opts: { submissionsClosed?: boolean; resubmitClosedMessage?: string | null } = {}) {
	return {
		submissionsClosed: opts.submissionsClosed ?? true,
		resubmitClosedMessage: opts.resubmitClosedMessage ?? null,
		projects: [],
		resubmit: null,
		hackatimeUnavailable: false,
		selected: [] as string[],
		defaults: EMPTY_DEFAULTS
	};
}

/**
 * The one place a participant submits a project. It waits in Expedition's
 * review queue first; once a reviewer approves it, Expedition writes the row
 * into Hack Club's own Unified YSWS table (see src/lib/server/queue.ts), with
 * the Hackatime ID and project set on the server.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireUser(locals, '/submit-to-hackclub');

	// reopening a submission that came back with "needs changes"
	const resubmitId = url.searchParams.get('resubmit');
	const selected = url.searchParams.getAll('project').filter(Boolean);
	const closed = submissionsClosedFor(user.id);
	if (resubmitId) {
		const window = await queueResubmitWindow(user.id, resubmitId);
		if (window.state === 'expired') {
			return blockedSubmitPage({ submissionsClosed: false, resubmitClosedMessage: window.message });
		}
	} else if (selected.length) {
		const window = await selectedProjectsResubmitWindow(user.id, selected);
		if (window.state === 'expired') {
			return blockedSubmitPage({ submissionsClosed: false, resubmitClosedMessage: window.message });
		}
		// After the close, a first-time visit shows the closed page. Needs-changes
		// resubmits still open the form while their 7-day window is running.
		if (closed && window.state !== 'open') return blockedSubmitPage();
	} else if (closed) {
		return blockedSubmitPage();
	}

	const hackatime = await connectionStatus(user.id);
	if (!hackatime.connected) {
		redirect(303, '/auth/hackatime?next=/submit-to-hackclub');
	}

	const [times, submissions, reviews, connected, profile, queued] = await Promise.all([
		fetchProjectTimes(user.id),
		listHackClubSubmissions(user.id),
		listOwnReviews(user.id),
		listConnectedProjects(user.id),
		fetchHackatimeProfile(user.id),
		listOwnQueued(user.id)
	]);

	// newest queued submission per project, if it hasn't been sent on yet
	const queuedByProject = new Map<string, string>();
	for (const q of queued) {
		for (const name of q.hackatime_projects?.length ? q.hackatime_projects : [q.project_name]) {
			const key = name.toLowerCase();
			if (!queuedByProject.has(key) && q.status !== 'sent') queuedByProject.set(key, q.status);
		}
	}

	const submittedNames = submissions.map((s) => (s.project_names_raw ?? '').toLowerCase());
	const reviewByProject = new Map(
		reviews.flatMap((r) =>
			(r.hackatime_projects?.length ? r.hackatime_projects : [r.hackatime_project]).map(
				(n) => [n.toLowerCase(), r] as const
			)
		)
	);

	const approvedShips: ApprovedShip[] = reviews
		.filter((r) => r.status === 'approved')
		.map((r) => ({
			recordId: r.airtable_record_id,
			projects: r.hackatime_projects?.length ? r.hackatime_projects : [r.hackatime_project],
			submittedHours: r.submitted_hours == null ? null : Number(r.submitted_hours),
			approvedHours: Number(r.approved_hours ?? 0)
		}));

	const projects = (times ?? [])
		.filter((t) => !t.archived)
		.map((t) => {
			const key = t.name.toLowerCase();
			const review = reviewByProject.get(key);
			const approved = review?.status === 'approved';
			return {
				name: t.name,
				seconds: t.totalSeconds,
				tracked: formatHours(t.totalSeconds),
				languages: t.languages.slice(0, 3),
				status:
					queuedByProject.get(key) ??
					review?.status ??
					(submittedNames.some((n) => n.includes(key)) ? 'pending' : null),
				connected: connected.includes(t.name),
				/** hours tracked since the last approval; null until it's been approved */
				newHours: approved ? unshippedHours(t.totalSeconds / 3600, approvedShips, [t.name]) : null
			};
		})
		// the ones they said they're working on come first
		.sort((a, b) => Number(b.connected) - Number(a.connected));

	// Prefilled so nobody retypes who they are: what they told Hack Club last
	// time first, then their Hack Club account, then what Hackatime knows.
	const last = queued[0] ?? submissions[0];
	const [first, ...rest] = (user.display_name ?? '').split(' ');

	const resubmit = resubmitId ? await getOwnForResubmit(user.id, resubmitId) : null;
	if (resubmit && !resubmit.resubmitOpen) {
		return blockedSubmitPage({
			submissionsClosed: false,
			resubmitClosedMessage: resubmitWindowClosedMessage(resubmit.reviewedAt)
		});
	}
	if (closed && resubmitId && !resubmit) {
		return blockedSubmitPage();
	}

	return {
		submissionsClosed: false,
		resubmitClosedMessage: null,
		projects,
		resubmit,
		hackatimeUnavailable: times === null,
		selected,
		defaults: {
			firstName: last?.first_name ?? first ?? '',
			lastName: last?.last_name ?? rest.join(' '),
			email: last?.email ?? user.email ?? profile?.email ?? '',
			githubUsername: last?.github_username ?? profile?.githubUsername ?? '',
			// from Hack Club Auth, when the app has the birthdate / address scopes
			birthday: user.hca_birthdate ?? '',
			...hcaAddress(user.hca_address)
		}
	};
};

/** Hack Club Auth's address claim → the submit form's fields. */
function hcaAddress(a: UserRow['hca_address']) {
	const [line1 = '', ...rest] = (a?.street_address ?? '').split('\n');
	return {
		addressLine1: line1,
		addressLine2: rest.join(', '),
		city: a?.locality ?? '',
		state: a?.region ?? '',
		zip: a?.postal_code ?? '',
		country: a?.country ?? ''
	};
}

const MAX_SCREENSHOT = 4 * 1024 * 1024;

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const user = requireUser(locals, '/submit-to-hackclub');
		requireUnbanned(user);

		let form: FormData;
		try {
			form = await request.formData();
		} catch (e) {
			console.error('submit-to-hackclub form parse failed', e);
			return fail(400, {
				message:
					'Could not read that submission. Try a smaller PNG or JPEG screenshot, then submit again. Nothing was saved.'
			});
		}

		try {
			const resubmitIdEarly = typeof form.get('resubmit_id') === 'string' ? (form.get('resubmit_id') as string) : null;
			const postedProjects = form
				.getAll('project')
				.map((v) => (typeof v === 'string' ? v.trim() : ''))
				.filter(Boolean);
			const write = await allowSubmissionWrite({
				userId: user.id,
				resubmitId: resubmitIdEarly,
				projectNames: postedProjects
			});
			if (!write.ok) {
				return write.reason === 'resubmit_expired'
					? resubmitWindowClosedFail(write.message)
					: submissionsClosedFail();
			}

			const hackatime = await connectionStatus(user.id);
			if (!hackatime.connected || !hackatime.hackatimeUserId) {
				return fail(400, { message: 'Connect Hackatime first, then submit.' });
			}

			const fields = parseSubmissionFields(form);

			// only a project that's actually in their own Hackatime counts
			const times = await fetchProjectTimes(user.id);
			const missing = times ? fields.hackatime_projects.filter((n) => !times.some((t) => t.name === n)) : [];
			if (missing.length) {
				throw new ValidationError(`"${missing[0]}" isn't in your Hackatime`, 'project');
			}

			const picked = (times ?? []).filter((t) => fields.hackatime_projects.includes(t.name));
			const trackedHours = picked.length ? Math.round((picked.reduce((sum, t) => sum + t.totalSeconds, 0) / 3600) * 100) / 100 : null;

			// one waiting submission per project, so the same hours can't be queued twice
			const waiting = (await listOwnQueued(user.id)).filter((q) => q.status === 'pending');
			const dupe = fields.hackatime_projects.find((n) =>
				waiting.some((q) => (q.hackatime_projects?.length ? q.hackatime_projects : [q.project_name]).includes(n))
			);
			if (dupe) {
				throw new ValidationError(`"${dupe}" is already waiting for review. Hang tight until it's decided.`, 'project');
			}

			// A project that was already approved ships again as an update: the
			// queue records only the hours tracked since that approval.
			const priors = await listPriorApprovals(user.id, fields.hackatime_projects);
			const ships: ApprovedShip[] = priors.map((p) => ({
				recordId: p.recordId,
				projects: p.projects,
				submittedHours: p.submittedHours,
				approvedHours: p.hours
			}));
			const trackedForQueue = hoursForSubmission(trackedHours, ships, fields.hackatime_projects);

			let lapse: string | null;
			try {
				lapse = normaliseLapseLinks(typeof form.get('lapse_links') === 'string' ? (form.get('lapse_links') as string) : null);
			} catch (e) {
				throw new ValidationError((e as Error).message, 'lapse_links');
			}

			const resubmitId = resubmitIdEarly;
			// Needs-changes can come back with the same hours. A fresh ship of an
			// already-approved project cannot: there is nothing new to review.
			if (!resubmitId && alreadyShippedHours(ships, fields.hackatime_projects) > 0 && trackedForQueue !== null && trackedForQueue <= 0) {
				throw new ValidationError('Nothing new to ship since this was approved. Log more time, then ship the update.', 'project');
			}
			const rawFile = form.get('screenshot');
			let file = rawFile instanceof File && rawFile.size > 0 ? rawFile : null;
			// a resubmission keeps its old screenshot unless they add a new one
			if (!file && !resubmitId) {
				throw new ValidationError('Add a screenshot of your project', 'screenshot');
			}
			if (file) {
				const normalized = await normalizeScreenshot(file);
				if (!normalized) {
					throw new ValidationError('The screenshot needs to be a PNG, JPEG, WebP, GIF or AVIF image', 'screenshot');
				}
				file = normalized;
			}
			if (file && file.size > MAX_SCREENSHOT) {
				throw new ValidationError('That screenshot is over 4 MB. Try a smaller one', 'screenshot');
			}

			if (resubmitId) {
				const changes = text(form.get('changes_made'), 'What you changed', { max: 2000 });
				if (!changes || changes.length < 10) throw new ValidationError('Say what you changed, so your reviewer knows what to look at', 'changes_made');
				// the same submission, updated, back in the review queue
				const ok = await resubmitQueued(user.id, resubmitId, fields, file, form.get('library') === 'yes', { [LAPSE_FIELD]: lapse }, trackedForQueue, changes);
				if (!ok) throw new ValidationError("That submission can't be resubmitted any more. Check your dashboard.");
			} else {
				// Waits for an Expedition reviewer; it only goes to Hack Club once
				// approved (see src/lib/server/queue.ts).
				const afterCloseResubmit =
					submissionsClosedFor(user.id) &&
					(await selectedProjectsSentBack(user.id, fields.hackatime_projects));
				await queueSubmission(
					user.id,
					hackatime.hackatimeUserId,
					fields,
					file!,
					form.get('library') === 'yes',
					lapse ? { [LAPSE_FIELD]: lapse } : {},
					trackedForQueue,
					{ afterCloseResubmit }
				);
			}
			for (const n of fields.hackatime_projects) await connectProject(user.id, n).catch(() => {});

			const shippingUpdate = !resubmitId && alreadyShippedHours(ships, fields.hackatime_projects) > 0;
			await notifySubmission({
				name: `${fields.first_name} ${fields.last_name}${resubmitId ? ' (resubmitted after changes)' : shippingUpdate ? ' (update)' : ''}`,
				email: fields.email,
				project: fields.project_name,
				codeUrl: fields.code_url,
				playableUrl: fields.playable_url,
				description: fields.description
			});

			return { submitted: fields.project_name, resubmitted: !!resubmitId };
		} catch (e) {
			if (e instanceof BannedError) error(403, BANNED_MESSAGE);
			if (e instanceof SubmissionsClosedError) return submissionsClosedFail();
			if (e instanceof ResubmitWindowClosedError) return resubmitWindowClosedFail(e.message);
			if (e instanceof Error && e.message === SUBMISSIONS_CLOSED_MESSAGE) return submissionsClosedFail();
			if (e instanceof Error && e.message.startsWith('The resubmit window for this project closed on ')) {
				return resubmitWindowClosedFail(e.message);
			}
			if (isHttpError(e)) throw e;
			if (e instanceof ValidationError) return fail(400, { message: e.message, field: e.field });
			console.error('submit-to-hackclub failed', e);
			// the reason, so an organiser can tell what broke from a screenshot of it
			const reason = (e instanceof Error ? e.message : String(e)).slice(0, 200);
			return fail(502, {
				message: `Something went wrong saving your submission. Nothing was saved, so you can try again in a minute. If it keeps happening, send an organiser this: ${reason}`
			});
		}
	}
};
