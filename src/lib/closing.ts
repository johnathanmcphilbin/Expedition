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

/**
 * After the close, a new project submission is refused. A resubmit of a
 * project already sent back for changes stays open so reviewers can finish
 * the queue.
 */
export function newSubmissionAllowed(opts: {
	nowMs?: number;
	/** In-place resubmit of a queue row (`?resubmit=`). */
	resubmitId?: string | null;
	/** Selected projects already have `changes_requested` from a reviewer. */
	sentBack?: boolean;
}): boolean {
	if (!expeditionClosed(opts.nowMs ?? Date.now())) return true;
	if (opts.resubmitId) return true;
	if (opts.sentBack) return true;
	return false;
}

export const pad2 = (n: number) => String(n).padStart(2, '0');
