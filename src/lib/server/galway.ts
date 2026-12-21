import type { Justifications } from './airtable';
import { createSubmission, saveJustifications, writeReviewToAirtable } from './airtable';
import type { HackClubSubmissionRow, QueuedSubmissionRow, SubmissionReviewRow, UserRow } from './database.types';
import { db } from './db';
import { downloadObject, removeObjects } from './files';
import { isReviewerOnly, reviewerName } from './guards';
import { getQueued } from './queue';

/** The review queue labels this account Shadow. Team lists may use that name. */
export const SHADOW_REVIEWER_ID = 'b7226136-59a6-4680-8a4a-67434caa2953';

export const GALWAY_HOURS = 5;
export const GALWAY_RECORD_PREFIX = 'galway:';

const ADDITIONAL = 'Justification - Additional Justification';
const BUCKET = 'submission-screenshots';

export function galwayRecordId(queueId: string): string {
	return `${GALWAY_RECORD_PREFIX}${queueId}`;
}

export function isGalwayRecord(id: string | null | undefined): boolean {
	return !!id && id.startsWith(GALWAY_RECORD_PREFIX);
}

export function isAirtableRecord(id: string | null | undefined): boolean {
	return !!id && /^rec[A-Za-z0-9]+$/.test(id);
}

/** Hours already saved on the project, or the 5 hour starting allowance. */
export function galwayStartingHours(saved: number | null | undefined): number {
	if (typeof saved === 'number' && Number.isFinite(saved) && saved > 0 && saved <= 200) return saved;
	return GALWAY_HOURS;
}

export function galwayJustification(aiUsed: boolean): string {
	const base =
		'Built in person at Expedition Galway. There is no Hackatime. The in-person allowance starts at 5 hours.';
	if (!aiUsed) return base;
	return `${base} AI use was declared.`;
}

/** Lowercase words, punctuation turned into spaces. Shared with the SQL helper galway_words. */
export function wordsOf(value: string | null | undefined): string {
	return (value ?? '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

/** True when `name` appears as its own words in the team list, not as a substring of another name. */
export function namedOnTeam(name: string | null | undefined, team: string | null | undefined): boolean {
	const needle = wordsOf(name);
	const hay = wordsOf(team);
	if (needle.length < 2 || hay.length < 2) return false;
	return ` ${hay} `.includes(` ${needle} `);
}

export function isGalwayTeamMember(
	viewer: Pick<UserRow, 'id' | 'display_name'>,
	team: string | null | undefined
): boolean {
	if (namedOnTeam(viewer.display_name, team)) return true;
	if (viewer.id === SHADOW_REVIEWER_ID && namedOnTeam('Shadow', team)) return true;
	return false;
}

export function withGalwayJustification(
	existing: Justifications | null | undefined,
	aiUsed: boolean
): Justifications {
	const next: Justifications = { ...(existing ?? {}) };
	const written = typeof next[ADDITIONAL] === 'string' ? next[ADDITIONAL].trim() : '';
	// A reviewer who already wrote Additional Justification keeps that text.
	// Prepending the no-Hackatime / 5 hour sentence would contradict a note
	// such as "Built in person at Expedition Galway" next to real Hackatime hours.
	if (written) {
		next[ADDITIONAL] = written;
		return next;
	}
	next[ADDITIONAL] = galwayJustification(aiUsed);
	return next;
}

/** The hours justification, then any extra private note the reviewer typed. */
export function galwayDecisionNotes(aiUsed: boolean, privateNotes: string | null): string {
	const line = galwayJustification(aiUsed);
	const extra = privateNotes?.trim() ?? '';
	if (!extra || extra === line || extra.startsWith(line)) return extra || line;
	return `${line}\n\n${extra}`;
}

export async function canReviewGalway(userId: string): Promise<boolean> {
	const { data, error } = await db().rpc('can_review_galway', { p_user_id: userId });
	if (error) {
		console.error('can_review_galway', error.message);
		return false;
	}
	return data === true;
}

type WriteArgs = {
	reviewerId: string;
	id: string;
	status: 'pending' | 'changes_requested' | 'rejected' | 'sent' | null;
	aiUsed: boolean;
	internalNotes: string | null;
	participantFeedback: string | null;
	justifications: Justifications;
	codeUrl: string | null;
	playableUrl: string | null;
	description: string | null;
	approvedHours: number;
	reopen?: boolean;
};

export async function writeGalwayQueue(args: WriteArgs): Promise<string | null> {
	const { error } = await db().rpc('galway_write', {
		p_reviewer_id: args.reviewerId,
		p_id: args.id,
		p_status: args.status,
		p_ai_used: args.aiUsed,
		p_internal_notes: args.internalNotes,
		p_participant_feedback: args.participantFeedback,
		p_justifications: args.justifications,
		p_code_url: args.codeUrl,
		p_playable_url: args.playableUrl,
		p_description: args.description,
		p_reopen: args.reopen ?? false,
		p_approved_hours: args.approvedHours
	});
	if (!error) return null;
	if (error.code === '42501' || error.code === 'P0002' || error.code === '22023' || error.code === '55000') {
		return error.message;
	}
	console.error('galway_write', error.message);
	return "Couldn't save that Galway review.";
}

function rpcMessage(error: { code?: string; message: string }, fallback: string): string {
	if (error.code === '42501' || error.code === 'P0002' || error.code === '22023' || error.code === '55000') {
		return error.message;
	}
	console.error(fallback, error.message);
	return fallback;
}

async function galwayScreenshot(
	row: QueuedSubmissionRow
): Promise<{ bytes: ArrayBuffer; contentType: string; filename: string } | { error: string }> {
	if (row.screenshot_path) {
		const file = await downloadObject(BUCKET, row.screenshot_path);
		if (!file) return { error: "Couldn't load the screenshot to send it. Try again." };
		return {
			bytes: file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer,
			contentType: file.contentType || row.screenshot_type || 'image/png',
			filename: row.screenshot_name ?? 'screenshot.png'
		};
	}
	const url = row.screenshot_url?.trim() ?? '';
	if (!/^https?:\/\//i.test(url)) {
		return { error: 'This Galway submission is missing its screenshot.' };
	}
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
		if (!res.ok) return { error: "Couldn't load the screenshot to send it. Try again." };
		const bytes = await res.arrayBuffer();
		if (!bytes.byteLength) return { error: "Couldn't load the screenshot to send it. Try again." };
		const contentType = res.headers.get('content-type') || row.screenshot_type || 'image/png';
		const ext = contentType.includes('jpeg') ? 'jpg' : contentType.includes('webp') ? 'webp' : contentType.includes('gif') ? 'gif' : 'png';
		return { bytes, contentType, filename: row.screenshot_name ?? `screenshot.${ext}` };
	} catch (e) {
		console.error('galway screenshot', e);
		return { error: "Couldn't load the screenshot to send it. Try again." };
	}
}

function missingAirtableFields(row: QueuedSubmissionRow): string | null {
	if (!row.birthday || !row.address_line1 || !row.city || !row.state || !row.country || !row.zip) {
		return 'This Galway submission is missing its birthday or address details.';
	}
	if (!row.screenshot_path && !row.screenshot_url) {
		return 'This Galway submission is missing its screenshot.';
	}
	return null;
}

function birthdayText(value: string): string {
	return value.slice(0, 10);
}

/**
 * Create or reuse the Hack Club Airtable row for a Galway project, write the
 * saved justifications and approved hours, and store the real rec… id.
 * Never credits Expedition participant hours.
 */
export async function pushGalwayToAirtable(params: {
	row: QueuedSubmissionRow;
	reviewer: UserRow;
	approvedHours: number;
	participantFeedback: string | null;
	justifications: Justifications;
	codeUrl: string;
	playableUrl: string;
	description: string;
}): Promise<{ ok: true; airtableRecordId: string } | { ok: false; message: string }> {
	const { data: lockedId, error: lockError } = await db().rpc('galway_begin_airtable', {
		p_reviewer_id: params.reviewer.id,
		p_id: params.row.id
	});
	if (lockError) return { ok: false, message: rpcMessage(lockError, "Couldn't start sending it to Airtable.") };

	try {
		const fresh = (await getQueued(params.row.id)) ?? params.row;
		let recordId = isAirtableRecord(fresh.airtable_record_id)
			? fresh.airtable_record_id
			: isAirtableRecord(typeof lockedId === 'string' ? lockedId : null)
				? (lockedId as string)
				: null;
		let createdTime = new Date().toISOString();

		if (!recordId) {
			const missing = missingAirtableFields(fresh);
			if (missing) return { ok: false, message: missing };
			const shot = await galwayScreenshot(fresh);
			if ('error' in shot) return { ok: false, message: shot.error };
			try {
				const record = await createSubmission(
					{
						hackatimeUserId: fresh.hackatime_user_id,
						projectName: fresh.project_name,
						codeUrl: params.codeUrl,
						playableUrl: params.playableUrl,
						description: params.description,
						firstName: fresh.first_name,
						lastName: fresh.last_name,
						email: fresh.email,
						githubUsername: fresh.github_username,
						birthday: birthdayText(fresh.birthday!),
						addressLine1: fresh.address_line1!,
						addressLine2: fresh.address_line2,
						city: fresh.city!,
						state: fresh.state!,
						country: fresh.country!,
						zip: fresh.zip!,
						heardAbout: fresh.heard_about,
						doingWell: fresh.doing_well,
						improve: fresh.improve
					},
					shot,
					params.justifications
				);
				recordId = record.id;
				createdTime = record.createdTime;
			} catch (e) {
				console.error('pushGalwayToAirtable: airtable create', e);
				return { ok: false, message: "Airtable didn't accept it. Nothing was sent, so you can try again." };
			}
			const stored = await db().rpc('galway_store_airtable_id', {
				p_reviewer_id: params.reviewer.id,
				p_id: fresh.id,
				p_record_id: recordId
			});
			if (stored.error) {
				return { ok: false, message: `Sent to Hack Club, but couldn't record it here: ${stored.error.message}. Try again.` };
			}
		}

		const cached: HackClubSubmissionRow = {
			airtable_record_id: recordId,
			user_id: fresh.user_id,
			hackatime_user_id: fresh.hackatime_user_id || null,
			first_name: fresh.first_name,
			last_name: fresh.last_name,
			email: fresh.email,
			github_username: fresh.github_username || null,
			code_url: params.codeUrl,
			playable_url: params.playableUrl,
			description: params.description,
			project_names_raw: fresh.project_name,
			airtable_status: null,
			country: fresh.country,
			airtable_created_at: createdTime,
			synced_at: new Date().toISOString()
		};
		const cache = await db().from('hackclub_submissions').upsert(cached, { onConflict: 'airtable_record_id' });
		if (cache.error) {
			return { ok: false, message: `Sent to Hack Club, but couldn't record it here: ${cache.error.message}. Try again.` };
		}

		try {
			if (Object.keys(params.justifications ?? {}).length) {
				await saveJustifications(recordId, params.justifications);
			}
			const review: SubmissionReviewRow = {
				id: fresh.id,
				airtable_record_id: recordId,
				user_id: fresh.user_id,
				hackatime_project: fresh.project_name,
				hackatime_projects: null,
				submitted_hours: null,
				approved_hours: params.approvedHours,
				status: 'approved',
				internal_notes: fresh.internal_notes,
				participant_feedback: params.participantFeedback,
				reviewer_id: params.reviewer.id,
				reviewed_at: new Date().toISOString(),
				created_at: fresh.created_at,
				updated_at: new Date().toISOString()
			};
			await writeReviewToAirtable(
				review,
				cached,
				isReviewerOnly(params.reviewer) ? reviewerName(params.reviewer) : null
			);
		} catch (e) {
			console.error('pushGalwayToAirtable: writing review fields', e);
			return {
				ok: false,
				message: e instanceof Error ? e.message : "Airtable didn't accept the review fields. Try again."
			};
		}

		return { ok: true, airtableRecordId: recordId };
	} finally {
		await db().rpc('galway_unlock_airtable', { p_id: params.row.id });
	}
}

async function clearGalwayPersonal(reviewerId: string, row: QueuedSubmissionRow): Promise<void> {
	const clearShot = !!row.screenshot_path && !row.library_opt_in;
	const finished = await db().rpc('galway_finish_airtable', {
		p_reviewer_id: reviewerId,
		p_id: row.id,
		p_clear_screenshot: clearShot
	});
	if (finished.error) console.error('galway_finish_airtable', finished.error.message);
	if (clearShot && row.screenshot_path) await removeObjects(BUCKET, [row.screenshot_path]);
}

/**
 * Approve a Galway project: save the review, push it to Hack Club's Airtable,
 * and mark it sent. Expedition participant hours are never credited.
 */
export async function approveGalway(params: {
	row: QueuedSubmissionRow;
	reviewer: UserRow;
	aiUsed: boolean;
	internalNotes: string | null;
	participantFeedback: string;
	justifications: Justifications;
	codeUrl: string;
	playableUrl: string;
	description: string;
	approvedHours: number;
}): Promise<{ ok: true } | { ok: false; message: string }> {
	const notes = galwayDecisionNotes(params.aiUsed, params.internalNotes);
	const justifications = withGalwayJustification(params.justifications, params.aiUsed);
	const common = {
		reviewerId: params.reviewer.id,
		id: params.row.id,
		aiUsed: params.aiUsed,
		internalNotes: notes,
		participantFeedback: params.participantFeedback,
		justifications,
		codeUrl: params.codeUrl,
		playableUrl: params.playableUrl,
		description: params.description,
		approvedHours: params.approvedHours
	};
	const saved = await writeGalwayQueue({ ...common, status: null });
	if (saved) return { ok: false, message: saved };

	const pushed = await pushGalwayToAirtable({
		row: { ...params.row, justifications },
		reviewer: params.reviewer,
		approvedHours: params.approvedHours,
		participantFeedback: params.participantFeedback,
		justifications,
		codeUrl: params.codeUrl,
		playableUrl: params.playableUrl,
		description: params.description
	});
	if (!pushed.ok) return pushed;

	const sent = await writeGalwayQueue({ ...common, status: 'sent' });
	if (sent) return { ok: false, message: sent };
	await clearGalwayPersonal(params.reviewer.id, params.row);
	return { ok: true };
}

/** After an approved Galway project's hours change, write the new amount to Airtable. */
export async function syncGalwayHoursToAirtable(
	row: QueuedSubmissionRow,
	reviewer: UserRow,
	approvedHours: number
): Promise<string | null> {
	if (!isAirtableRecord(row.airtable_record_id)) return null;
	const cached = await db()
		.from('hackclub_submissions')
		.select('*')
		.eq('airtable_record_id', row.airtable_record_id)
		.maybeSingle();
	if (!cached.data) return "The Airtable row isn't cached here yet.";
	try {
		await writeReviewToAirtable(
			{
				id: row.id,
				airtable_record_id: row.airtable_record_id!,
				user_id: row.user_id,
				hackatime_project: row.project_name,
				hackatime_projects: null,
				submitted_hours: null,
				approved_hours: approvedHours,
				status: 'approved',
				internal_notes: row.internal_notes,
				participant_feedback: row.participant_feedback,
				reviewer_id: reviewer.id,
				reviewed_at: row.reviewed_at,
				created_at: row.created_at,
				updated_at: new Date().toISOString()
			},
			cached.data as HackClubSubmissionRow,
			isReviewerOnly(reviewer) ? reviewerName(reviewer) : null
		);
		return null;
	} catch (e) {
		console.error('syncGalwayHoursToAirtable', e);
		return e instanceof Error ? e.message : "Airtable didn't accept the hours.";
	}
}

export function galwayNeedsAirtable(row: Pick<QueuedSubmissionRow, 'origin' | 'status' | 'airtable_record_id'>): boolean {
	return row.origin === 'galway' && row.status === 'sent' && !isAirtableRecord(row.airtable_record_id);
}

/**
 * Push every already-approved Galway project that still has no real rec…
 * Airtable id. Safe to retry: a stored rec… id is reused, and hours are
 * never credited.
 */
export async function pushApprovedGalwayToAirtable(
	reviewer: UserRow
): Promise<{ pushed: number; skipped: number; errors: string[] }> {
	const { data, error } = await db()
		.from('submission_queue')
		.select('*')
		.eq('origin', 'galway')
		.eq('status', 'sent')
		.order('created_at', { ascending: true });
	if (error) return { pushed: 0, skipped: 0, errors: [error.message] };

	let pushed = 0;
	let skipped = 0;
	const errors: string[] = [];
	for (const row of (data ?? []) as QueuedSubmissionRow[]) {
		if (!galwayNeedsAirtable(row)) {
			skipped += 1;
			continue;
		}
		const result = await pushGalwayToAirtable({
			row,
			reviewer,
			approvedHours: galwayStartingHours(row.approved_hours),
			participantFeedback: row.participant_feedback,
			justifications: withGalwayJustification(row.justifications, row.ai_used),
			codeUrl: row.code_url,
			playableUrl: row.playable_url,
			description: row.description
		});
		if (!result.ok) {
			errors.push(`${row.project_name}: ${result.message}`);
			continue;
		}
		await clearGalwayPersonal(reviewer.id, row);
		pushed += 1;
	}
	return { pushed, skipped, errors };
}
