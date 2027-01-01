import { fail } from '@sveltejs/kit';
import {
	SUBMISSIONS_CLOSED_MESSAGE,
	newSubmissionAllowed,
	resubmitWindowClosedMessage,
	resubmitWindowOpen,
	submissionsClosedFor
} from '$lib/closing';
import { listOwnReviews } from './queries';
import { getQueued, hackatimeNames, listOwnQueued } from './queue';
import type { QueuedSubmissionRow, SubmissionReviewRow } from './database.types';

export class SubmissionsClosedError extends Error {
	constructor() {
		super(SUBMISSIONS_CLOSED_MESSAGE);
		this.name = 'SubmissionsClosedError';
	}
}

export class ResubmitWindowClosedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ResubmitWindowClosedError';
	}
}

/** Refuse a brand-new queue insert once Expedition has closed for this user. */
export function assertNewSubmissionsOpen(nowMs = Date.now(), userId?: string | null): void {
	if (submissionsClosedFor(userId, nowMs)) throw new SubmissionsClosedError();
}

export function submissionsClosedFail() {
	return fail(403, { message: SUBMISSIONS_CLOSED_MESSAGE, closed: true });
}

export function resubmitWindowClosedFail(message: string) {
	return fail(403, { message, resubmitClosed: true });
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

export type ResubmitWindow =
	| { state: 'open'; sentBackAt: string | null; message: null }
	| { state: 'expired'; sentBackAt: string | null; message: string }
	| { state: 'none'; sentBackAt: null; message: null };

function windowFor(sentBackAt: string | null, nowMs: number): ResubmitWindow {
	if (resubmitWindowOpen(sentBackAt, nowMs)) {
		return { state: 'open', sentBackAt, message: null };
	}
	return { state: 'expired', sentBackAt, message: resubmitWindowClosedMessage(sentBackAt) };
}

/**
 * In-place queue resubmit (`?resubmit=`). The current `reviewed_at` is when
 * this needs-changes decision was sent back.
 */
export async function queueResubmitWindow(
	userId: string,
	id: string,
	nowMs = Date.now()
): Promise<ResubmitWindow> {
	const row = await getQueued(id);
	if (!row || row.user_id !== userId || row.status !== 'changes_requested') {
		return { state: 'none', sentBackAt: null, message: null };
	}
	return windowFor(row.reviewed_at, nowMs);
}

function newestQueuedFor(
	queued: QueuedSubmissionRow[],
	name: string
): QueuedSubmissionRow | undefined {
	const key = name.toLowerCase();
	return queued.find((q) => hackatimeNames(q).some((n) => n.toLowerCase() === key));
}

function reviewFor(reviews: SubmissionReviewRow[], name: string): SubmissionReviewRow | undefined {
	const key = name.toLowerCase();
	return reviews.find((r) => namesOf(r).some((n) => n.toLowerCase() === key));
}

/**
 * Needs-changes window for the selected Hackatime projects. A waiting queue
 * row is the newest word; otherwise a `changes_requested` queue row or Hack
 * Club review counts. Every selected project must still be inside its window.
 */
export async function selectedProjectsResubmitWindow(
	userId: string,
	projectNames: string[],
	nowMs = Date.now()
): Promise<ResubmitWindow> {
	if (!projectNames.length) return { state: 'none', sentBackAt: null, message: null };
	const [queued, reviews] = await Promise.all([listOwnQueued(userId), listOwnReviews(userId)]);

	let latestSentBack: string | null = null;
	for (const name of projectNames) {
		const q = newestQueuedFor(queued, name);
		let sentBackAt: string | null | undefined;
		if (q) {
			if (q.status !== 'changes_requested') return { state: 'none', sentBackAt: null, message: null };
			sentBackAt = q.reviewed_at;
		} else {
			const r = reviewFor(reviews, name);
			if (!r || r.status !== 'changes_requested') {
				return { state: 'none', sentBackAt: null, message: null };
			}
			sentBackAt = r.reviewed_at;
		}
		const window = windowFor(sentBackAt ?? null, nowMs);
		if (window.state === 'expired') return window;
		if (sentBackAt && (!latestSentBack || sentBackAt > latestSentBack)) latestSentBack = sentBackAt;
	}
	return { state: 'open', sentBackAt: latestSentBack, message: null };
}

/**
 * True when every selected Hackatime project is already waiting on changes
 * from a reviewer and that resubmit window is still open. Used so a sent-back
 * project can still be resubmitted after the close, including the older Hack
 * Club review path that opens a new form rather than `?resubmit=`.
 */
export async function selectedProjectsSentBack(
	userId: string,
	projectNames: string[],
	nowMs = Date.now()
): Promise<boolean> {
	const window = await selectedProjectsResubmitWindow(userId, projectNames, nowMs);
	return window.state === 'open';
}

export type SubmissionWriteCheck =
	| { ok: true }
	| { ok: false; reason: 'closed' | 'resubmit_expired'; message: string };

/** Whether this POST may create or update a submission. */
export async function allowSubmissionWrite(opts: {
	userId: string;
	resubmitId: string | null;
	projectNames: string[];
	nowMs?: number;
}): Promise<SubmissionWriteCheck> {
	const nowMs = opts.nowMs ?? Date.now();

	if (opts.resubmitId) {
		const window = await queueResubmitWindow(opts.userId, opts.resubmitId, nowMs);
		if (window.state === 'open') return { ok: true };
		if (window.state === 'expired') {
			return { ok: false, reason: 'resubmit_expired', message: window.message };
		}
		if (submissionsClosedFor(opts.userId, nowMs)) {
			return { ok: false, reason: 'closed', message: SUBMISSIONS_CLOSED_MESSAGE };
		}
		return { ok: true };
	}

	const window = await selectedProjectsResubmitWindow(opts.userId, opts.projectNames, nowMs);
	if (window.state === 'expired') {
		return { ok: false, reason: 'resubmit_expired', message: window.message };
	}
	if (newSubmissionAllowed({ nowMs, resubmitOpen: window.state === 'open', userId: opts.userId })) {
		return { ok: true };
	}
	return { ok: false, reason: 'closed', message: SUBMISSIONS_CLOSED_MESSAGE };
}
