import type { Justifications } from './airtable';
import type { QueuedSubmissionRow, UserRow } from './database.types';
import { db } from './db';
import { getOrCreateReview } from './queries';
import { submitReview } from './review';

/** The review queue labels this account Shadow. Team lists may use that name. */
export const SHADOW_REVIEWER_ID = 'b7226136-59a6-4680-8a4a-67434caa2953';

export const GALWAY_HOURS = 5;
export const GALWAY_RECORD_PREFIX = 'galway:';

const ADDITIONAL = 'Justification - Additional Justification';

export function galwayRecordId(queueId: string): string {
	return `${GALWAY_RECORD_PREFIX}${queueId}`;
}

export function isGalwayRecord(id: string | null | undefined): boolean {
	return !!id && id.startsWith(GALWAY_RECORD_PREFIX);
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
	const standard = galwayJustification(aiUsed);
	const written = typeof next[ADDITIONAL] === 'string' ? next[ADDITIONAL].trim() : '';
	next[ADDITIONAL] = !written || written === standard || written.startsWith(standard) ? standard : `${standard}\n\n${written}`;
	if (written.startsWith(standard)) next[ADDITIONAL] = written;
	if (!written) next[ADDITIONAL] = standard;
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

/**
 * Approve without Airtable. Credits hours through review_hackclub_submission,
 * the same ledger path as every other approval. The local record id is
 * galway:<queue id>, which sync never treats as an Airtable row.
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

	const recordId = galwayRecordId(params.row.id);
	const cache = await db().from('hackclub_submissions').upsert(
		{
			airtable_record_id: recordId,
			user_id: params.row.user_id,
			hackatime_user_id: null,
			first_name: params.row.first_name,
			last_name: params.row.last_name,
			email: params.row.email,
			github_username: params.row.github_username || null,
			code_url: params.codeUrl,
			playable_url: params.playableUrl,
			description: params.description,
			project_names_raw: params.row.project_name,
			airtable_status: 'in-person',
			country: params.row.country,
			airtable_created_at: params.row.created_at,
			synced_at: new Date().toISOString()
		},
		{ onConflict: 'airtable_record_id' }
	);
	if (cache.error) return { ok: false, message: `Couldn't record the approval: ${cache.error.message}` };

	const review = await getOrCreateReview(recordId, params.row.user_id, params.row.project_name, null, []);
	const result = await submitReview({
		reviewId: review.id,
		reviewerId: params.reviewer.id,
		status: 'approved',
		approvedHours: params.approvedHours,
		internalNotes: notes,
		participantFeedback: params.participantFeedback,
		submittedHours: null
	});
	if (!result.ok && !/already/i.test(result.message)) return result;

	const sent = await writeGalwayQueue({ ...common, status: 'sent' });
	if (sent) return { ok: false, message: sent };
	return { ok: true };
}
