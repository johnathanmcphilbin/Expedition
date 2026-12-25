/**
 * Expedition closes at midnight UTC entering 1 January 2027.
 * Ireland is on GMT in winter, so Irish time is UTC — the same convention
 * the Galway event dates already use.
 */
export const CLOSES_AT = '2027-01-01T00:00:00Z';
export const CLOSES_AT_MS = Date.parse(CLOSES_AT);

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

export const pad2 = (n: number) => String(n).padStart(2, '0');
