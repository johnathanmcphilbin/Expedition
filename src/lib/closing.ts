/**
 * Expedition closes at midnight UTC entering 1 January 2027.
 * Ireland is on GMT in winter, so Irish time is UTC — the same convention
 * the Galway event dates already use.
 *
 * The countdown and the submission close share this instant so they cannot
 * drift apart.
 */
export const CLOSES_AT = '2027-01-01T00:00:00Z';
export const CLOSES_AT_MS = Date.parse(CLOSES_AT);

/** Where unfinished Expedition projects can go after the close. */
export const FJORD_IT_URL = 'https://fjording.hackclub.com';

export const SUBMISSIONS_CLOSED_MESSAGE =
	'Expedition has closed. New project submissions are no longer accepted. Unfinished projects can continue on Fjord It.';

/**
 * Late-ship windows after the public close. Keyed by Expedition `users.id`.
 * A listed user can ship and submit new projects while `now` is still before
 * their cutoff. Everyone else stays closed at `CLOSES_AT`.
 */
export const LATE_SHIP_EXCEPTIONS: Readonly<Record<string, string>> = {
	'82b1a569-ae76-4114-be62-9c3597683dac': '2027-01-08T00:00:00Z'
};

/** Builders have this long to resubmit after a needs-changes review. */
export const RESUBMIT_WINDOW_DAYS = 7;
export const RESUBMIT_WINDOW_MS = RESUBMIT_WINDOW_DAYS * 86_400_000;

/**
 * Anyone already in needs changes when Expedition closes gets until this
 * instant: close + 7 days = 2027-01-08T00:00:00Z.
 */
export const RESUBMIT_AFTER_CLOSE_AT_MS = CLOSES_AT_MS + RESUBMIT_WINDOW_MS;
export const RESUBMIT_AFTER_CLOSE_AT = new Date(RESUBMIT_AFTER_CLOSE_AT_MS).toISOString();

export type Remaining = {
	closed: boolean;
	days: number;
	hours: number;
	minutes: number;
	seconds: number;
	totalMs: number;
};

/** Split the time left until `targetMs` into calendar-style units. */
export function remainingUntil(nowMs: number, targetMs = CLOSES_AT_MS): Remaining {
	const totalMs = Math.max(0, targetMs - nowMs);
	const closed = totalMs <= 0;
	const totalSec = Math.floor(totalMs / 1000);
	return {
		closed,
		days: Math.floor(totalSec / 86_400),
		hours: Math.floor((totalSec % 86_400) / 3_600),
		minutes: Math.floor((totalSec % 3_600) / 60),
		seconds: totalSec % 60,
		totalMs
	};
}

/** True at `CLOSES_AT` and after. Same instant the countdown uses. */
export function expeditionClosed(nowMs = Date.now(), targetMs = CLOSES_AT_MS): boolean {
	return remainingUntil(nowMs, targetMs).closed;
}

/** True while this user is on the late-ship list and still before their cutoff. */
export function lateShipOpen(
	userId: string | null | undefined,
	nowMs = Date.now(),
	exceptions: Readonly<Record<string, string>> = LATE_SHIP_EXCEPTIONS
): boolean {
	if (!userId) return false;
	const cutoff = exceptions[userId];
	if (!cutoff) return false;
	const cutoffMs = Date.parse(cutoff);
	return Number.isFinite(cutoffMs) && nowMs < cutoffMs;
}

/**
 * True when new submissions are closed for this user. The public countdown
 * still uses `expeditionClosed`; this is the ship and submit gate.
 */
export function submissionsClosedFor(userId: string | null | undefined, nowMs = Date.now()): boolean {
	if (lateShipOpen(userId, nowMs)) return false;
	return expeditionClosed(nowMs);
}

/**
 * When a needs-changes review was sent back. `reviewed_at` is the source of
 * truth: it is set on the decision and cleared on resubmit or admin reopen.
 * A missing timestamp is treated as the close, so existing rows still get
 * until 7 days after close.
 */
export function sentBackMs(sentBackAt: string | null | undefined, closesAtMs = CLOSES_AT_MS): number {
	const parsed = sentBackAt ? Date.parse(sentBackAt) : NaN;
	return Number.isFinite(parsed) ? parsed : closesAtMs;
}

/**
 * Resubmit deadline = max(when the needs-changes review was sent back, the
 * close) + 7 days. A later send-back starts a fresh 7 days from that review.
 */
export function resubmitDeadlineMs(
	sentBackAt: string | null | undefined,
	closesAtMs = CLOSES_AT_MS
): number {
	return Math.max(sentBackMs(sentBackAt, closesAtMs), closesAtMs) + RESUBMIT_WINDOW_MS;
}

/** True while `nowMs` is still before the resubmit deadline. */
export function resubmitWindowOpen(
	sentBackAt: string | null | undefined,
	nowMs = Date.now(),
	closesAtMs = CLOSES_AT_MS
): boolean {
	return nowMs < resubmitDeadlineMs(sentBackAt, closesAtMs);
}

/** Friendly UTC date, e.g. "Jan 8". Close and deadlines are midnight UTC. */
export function formatDeadlineDate(deadlineMs: number): string {
	return new Date(deadlineMs).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
}

export function resubmitByLabel(sentBackAt: string | null | undefined, closesAtMs = CLOSES_AT_MS): string {
	return `Resubmit by ${formatDeadlineDate(resubmitDeadlineMs(sentBackAt, closesAtMs))}`;
}

export function resubmitWindowClosedMessage(
	sentBackAt: string | null | undefined,
	closesAtMs = CLOSES_AT_MS
): string {
	return `The resubmit window for this project closed on ${formatDeadlineDate(resubmitDeadlineMs(sentBackAt, closesAtMs))}.`;
}

/**
 * After the close, a new project submission is refused. A needs-changes
 * resubmit stays open only while its 7-day window is still running.
 */
export function newSubmissionAllowed(opts: {
	nowMs?: number;
	/** Verified needs-changes resubmit still inside its window. */
	resubmitOpen?: boolean;
	userId?: string | null;
}): boolean {
	if (!submissionsClosedFor(opts.userId, opts.nowMs ?? Date.now())) return true;
	if (opts.resubmitOpen) return true;
	return false;
}

export const pad2 = (n: number) => String(n).padStart(2, '0');
