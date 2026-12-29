import { fail } from '@sveltejs/kit';
import {
	SUBMISSIONS_CLOSED_MESSAGE,
	expeditionClosed,
	newSubmissionAllowed
} from '$lib/closing';
import { listOwnReviews } from './queries';
import { hackatimeNames, listOwnQueued } from './queue';

export class SubmissionsClosedError extends Error {
	constructor() {
		super(SUBMISSIONS_CLOSED_MESSAGE);
		this.name = 'SubmissionsClosedError';
	}
}

/** Refuse a brand-new queue insert once Expedition has closed. */
export function assertNewSubmissionsOpen(nowMs = Date.now()): void {
	if (expeditionClosed(nowMs)) throw new SubmissionsClosedError();
}

export function submissionsClosedFail() {
	return fail(403, { message: SUBMISSIONS_CLOSED_MESSAGE, closed: true });
}

function namesOf(row: {
	hackatime_projects?: string[] | null;
	hackatime_project?: string | null;
	project_name?: string | null;
	hardware?: boolean;
}): string[] {
	if (row.hackatime_projects?.length) return row.hackatime_projects;
	if (row.hackatime_project) return [row.hackatime_project];
	if (row.hardware) return [];
	return row.project_name ? [row.project_name] : [];
}

/**
 * True when every selected Hackatime project is already waiting on changes
 * from a reviewer. Used so a sent-back project can still be resubmitted
 * after the close, including the older Hack Club review path that opens a
 * new form rather than `?resubmit=`.
 */
export async function selectedProjectsSentBack(userId: string, projectNames: string[]): Promise<boolean> {
	if (!projectNames.length) return false;
	const wanted = new Set(projectNames.map((n) => n.toLowerCase()));
	const [queued, reviews] = await Promise.all([listOwnQueued(userId), listOwnReviews(userId)]);

	const sentBack = new Set<string>();
	for (const q of queued) {
		if (q.status !== 'changes_requested') continue;
		for (const name of hackatimeNames(q)) sentBack.add(name.toLowerCase());
	}
	for (const r of reviews) {
		if (r.status !== 'changes_requested') continue;
		for (const name of namesOf(r)) sentBack.add(name.toLowerCase());
	}

	for (const name of wanted) {
		if (!sentBack.has(name)) return false;
	}
	return true;
}

/** Whether this POST may create or update a submission after the deadline. */
export async function allowSubmissionWrite(opts: {
	userId: string;
	resubmitId: string | null;
	projectNames: string[];
	nowMs?: number;
}): Promise<boolean> {
	const nowMs = opts.nowMs ?? Date.now();
	if (newSubmissionAllowed({ nowMs, resubmitId: opts.resubmitId })) return true;
	const sentBack = await selectedProjectsSentBack(opts.userId, opts.projectNames);
	return newSubmissionAllowed({ nowMs, sentBack });
}
