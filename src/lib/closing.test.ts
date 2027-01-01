import { describe, expect, it } from 'vitest';
import {
	CLOSES_AT,
	CLOSES_AT_MS,
	FJORD_IT_URL,
	LATE_SHIP_EXCEPTIONS,
	RESUBMIT_AFTER_CLOSE_AT,
	RESUBMIT_AFTER_CLOSE_AT_MS,
	RESUBMIT_WINDOW_DAYS,
	expeditionClosed,
	formatDeadlineDate,
	lateShipOpen,
	newSubmissionAllowed,
	pad2,
	remainingUntil,
	resubmitByLabel,
	resubmitDeadlineMs,
	resubmitWindowClosedMessage,
	resubmitWindowOpen,
	submissionsClosedFor
} from './closing';

const LATE_SHIP_USER = '82b1a569-ae76-4114-be62-9c3597683dac';
const LATE_SHIP_CUTOFF_MS = Date.parse('2027-01-08T00:00:00Z');
const OTHER_USER = '00000000-0000-4000-8000-000000000001';

describe('Expedition closing countdown', () => {
	it('targets midnight UTC entering 1 January 2027', () => {
		expect(CLOSES_AT).toBe('2027-01-01T00:00:00Z');
		expect(CLOSES_AT_MS).toBe(Date.UTC(2027, 0, 1, 0, 0, 0));
	});

	it('counts a week out from Christmas Day 2026', () => {
		const remaining = remainingUntil(Date.parse('2026-12-25T00:00:00Z'));
		expect(remaining.closed).toBe(false);
		expect(remaining.days).toBe(7);
		expect(remaining.hours).toBe(0);
		expect(remaining.minutes).toBe(0);
		expect(remaining.seconds).toBe(0);
	});

	it('splits leftover hours, minutes and seconds', () => {
		const remaining = remainingUntil(Date.parse('2026-12-31T22:58:57Z'));
		expect(remaining).toMatchObject({
			closed: false,
			days: 0,
			hours: 1,
			minutes: 1,
			seconds: 3
		});
	});

	it('closes at the target instant and stays closed after', () => {
		expect(remainingUntil(CLOSES_AT_MS).closed).toBe(true);
		expect(remainingUntil(CLOSES_AT_MS + 1)).toMatchObject({
			closed: true,
			days: 0,
			hours: 0,
			minutes: 0,
			seconds: 0,
			totalMs: 0
		});
	});

	it('pads unit values to two digits', () => {
		expect(pad2(0)).toBe('00');
		expect(pad2(7)).toBe('07');
		expect(pad2(12)).toBe('12');
	});
});

describe('submission close uses the countdown deadline', () => {
	it('stays open until the countdown instant', () => {
		expect(expeditionClosed(CLOSES_AT_MS - 1)).toBe(false);
		expect(remainingUntil(CLOSES_AT_MS - 1).closed).toBe(false);
		expect(newSubmissionAllowed({ nowMs: CLOSES_AT_MS - 1 })).toBe(true);
	});

	it('closes new submissions at the same instant the countdown closes', () => {
		expect(expeditionClosed(CLOSES_AT_MS)).toBe(true);
		expect(remainingUntil(CLOSES_AT_MS).closed).toBe(true);
		expect(newSubmissionAllowed({ nowMs: CLOSES_AT_MS })).toBe(false);
		expect(newSubmissionAllowed({ nowMs: CLOSES_AT_MS + 1 })).toBe(false);
	});

	it('allows a needs-changes resubmit after the close only while its window is open', () => {
		expect(newSubmissionAllowed({ nowMs: CLOSES_AT_MS, resubmitOpen: true })).toBe(true);
		expect(newSubmissionAllowed({ nowMs: CLOSES_AT_MS + 60_000, resubmitOpen: true })).toBe(true);
		expect(newSubmissionAllowed({ nowMs: RESUBMIT_AFTER_CLOSE_AT_MS, resubmitOpen: false })).toBe(false);
	});

	it('lets the late-ship user submit new projects until their cutoff', () => {
		expect(LATE_SHIP_EXCEPTIONS[LATE_SHIP_USER]).toBe('2027-01-08T00:00:00Z');
		expect(lateShipOpen(LATE_SHIP_USER, CLOSES_AT_MS)).toBe(true);
		expect(submissionsClosedFor(LATE_SHIP_USER, CLOSES_AT_MS)).toBe(false);
		expect(newSubmissionAllowed({ nowMs: CLOSES_AT_MS, userId: LATE_SHIP_USER })).toBe(true);
		expect(newSubmissionAllowed({ nowMs: LATE_SHIP_CUTOFF_MS - 1, userId: LATE_SHIP_USER })).toBe(true);
		expect(lateShipOpen(LATE_SHIP_USER, LATE_SHIP_CUTOFF_MS)).toBe(false);
		expect(submissionsClosedFor(LATE_SHIP_USER, LATE_SHIP_CUTOFF_MS)).toBe(true);
		expect(newSubmissionAllowed({ nowMs: LATE_SHIP_CUTOFF_MS, userId: LATE_SHIP_USER })).toBe(false);
	});

	it('keeps everyone else closed after the public deadline', () => {
		expect(lateShipOpen(OTHER_USER, CLOSES_AT_MS)).toBe(false);
		expect(submissionsClosedFor(OTHER_USER, CLOSES_AT_MS)).toBe(true);
		expect(newSubmissionAllowed({ nowMs: CLOSES_AT_MS, userId: OTHER_USER })).toBe(false);
		expect(submissionsClosedFor(null, CLOSES_AT_MS)).toBe(true);
		expect(expeditionClosed(CLOSES_AT_MS)).toBe(true);
	});

	it('points unfinished work at Fjord It', () => {
		expect(FJORD_IT_URL).toBe('https://fjording.hackclub.com');
	});
});

describe('needs-changes resubmit window', () => {
	it('gives anyone already sent back at close until 7 days after close', () => {
		expect(RESUBMIT_WINDOW_DAYS).toBe(7);
		expect(RESUBMIT_AFTER_CLOSE_AT).toBe('2027-01-08T00:00:00.000Z');
		expect(resubmitDeadlineMs('2026-12-20T15:00:00Z')).toBe(RESUBMIT_AFTER_CLOSE_AT_MS);
		expect(resubmitDeadlineMs('2026-12-31T23:00:00Z')).toBe(Date.parse('2027-01-08T00:00:00Z'));
		expect(resubmitByLabel('2026-12-20T15:00:00Z')).toBe('Resubmit by Jan 8');
	});

	it('treats a missing reviewed_at as sent back at close, so existing rows keep the Jan 8 window', () => {
		expect(resubmitDeadlineMs(null)).toBe(RESUBMIT_AFTER_CLOSE_AT_MS);
		expect(resubmitWindowOpen(null, Date.parse('2027-01-07T23:59:59Z'))).toBe(true);
		expect(resubmitWindowOpen(null, RESUBMIT_AFTER_CLOSE_AT_MS)).toBe(false);
	});

	it('starts a fresh 7 days from a review sent back after the close', () => {
		const sentBack = '2027-01-03T12:00:00Z';
		expect(resubmitDeadlineMs(sentBack)).toBe(Date.parse('2027-01-10T12:00:00Z'));
		expect(resubmitWindowOpen(sentBack, Date.parse('2027-01-10T11:59:59Z'))).toBe(true);
		expect(resubmitWindowOpen(sentBack, Date.parse('2027-01-10T12:00:00Z'))).toBe(false);
		expect(resubmitByLabel(sentBack)).toBe('Resubmit by Jan 10');
	});

	it('uses max(sent back, close) + 7 days', () => {
		expect(resubmitDeadlineMs('2026-12-28T00:00:00Z')).toBe(
			Math.max(Date.parse('2026-12-28T00:00:00Z'), CLOSES_AT_MS) + 7 * 86_400_000
		);
		expect(resubmitDeadlineMs('2027-01-02T00:00:00Z')).toBe(
			Math.max(Date.parse('2027-01-02T00:00:00Z'), CLOSES_AT_MS) + 7 * 86_400_000
		);
	});

	it('closes the window at the deadline instant', () => {
		expect(resubmitWindowOpen('2026-12-15T00:00:00Z', RESUBMIT_AFTER_CLOSE_AT_MS - 1)).toBe(true);
		expect(resubmitWindowOpen('2026-12-15T00:00:00Z', RESUBMIT_AFTER_CLOSE_AT_MS)).toBe(false);
		expect(resubmitWindowClosedMessage('2026-12-15T00:00:00Z')).toBe(
			'The resubmit window for this project closed on Jan 8.'
		);
		expect(formatDeadlineDate(RESUBMIT_AFTER_CLOSE_AT_MS)).toBe('Jan 8');
	});
});
