import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLOSES_AT_MS, SUBMISSIONS_CLOSED_MESSAGE } from '$lib/closing';
import { SubmissionsClosedError, assertNewSubmissionsOpen } from './submission-close';

const LATE_SHIP_USER = '82b1a569-ae76-4114-be62-9c3597683dac';
const LATE_SHIP_CUTOFF_MS = Date.parse('2027-01-08T00:00:00Z');
const OTHER_USER = '00000000-0000-4000-8000-000000000001';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('server submission close', () => {
	it('lets a new submission through before the countdown ends', () => {
		vi.spyOn(Date, 'now').mockReturnValue(CLOSES_AT_MS - 1);
		expect(() => assertNewSubmissionsOpen()).not.toThrow();
	});

	it('refuses a new submission at the countdown instant', () => {
		vi.spyOn(Date, 'now').mockReturnValue(CLOSES_AT_MS);
		expect(() => assertNewSubmissionsOpen()).toThrow(SubmissionsClosedError);
		try {
			assertNewSubmissionsOpen();
		} catch (e) {
			expect((e as Error).message).toBe(SUBMISSIONS_CLOSED_MESSAGE);
		}
	});

	it('refuses a new submission after the countdown ends', () => {
		expect(() => assertNewSubmissionsOpen(CLOSES_AT_MS + 1)).toThrow(SubmissionsClosedError);
	});

	it('lets the late-ship user through after the public close until their cutoff', () => {
		expect(() => assertNewSubmissionsOpen(CLOSES_AT_MS, LATE_SHIP_USER)).not.toThrow();
		expect(() => assertNewSubmissionsOpen(LATE_SHIP_CUTOFF_MS - 1, LATE_SHIP_USER)).not.toThrow();
		expect(() => assertNewSubmissionsOpen(LATE_SHIP_CUTOFF_MS, LATE_SHIP_USER)).toThrow(
			SubmissionsClosedError
		);
	});

	it('still refuses everyone else after the public close', () => {
		expect(() => assertNewSubmissionsOpen(CLOSES_AT_MS, OTHER_USER)).toThrow(SubmissionsClosedError);
		expect(() => assertNewSubmissionsOpen(CLOSES_AT_MS + 1, OTHER_USER)).toThrow(SubmissionsClosedError);
	});
});

describe('every participant create path is gated', () => {
	it('blocks new queue inserts after the close, including hardware', () => {
		const queue = readFileSync(new URL('./queue.ts', import.meta.url), 'utf8');
		const insert = queue.slice(
			queue.indexOf('export async function queueSubmission'),
			queue.indexOf('export async function listOwnQueued')
		);
		expect(insert).toContain('submissionsClosedFor');
		expect(insert).toContain('afterCloseResubmit');
		const resubmit = queue.slice(queue.indexOf('export async function resubmitQueued'));
		expect(resubmit).not.toContain('submissionsClosedFor');
		expect(resubmit).not.toContain('expeditionClosed');
		expect(resubmit).toContain('resubmitWindowOpen');
		expect(resubmit).toContain('resubmitWindowClosedMessage');
	});

	it('checks the close on the submit form before writing', () => {
		const submit = readFileSync(new URL('../../routes/submit-to-hackclub/+page.server.ts', import.meta.url), 'utf8');
		expect(submit).toContain('allowSubmissionWrite');
		expect(submit).toContain('submissionsClosedFor');
		expect(submit).toContain('queueSubmission');
		expect(submit).toContain('resubmitQueued');
		expect(submit).toContain('resubmitWindowClosedFail');
		const action = submit.slice(submit.indexOf('export const actions'));
		expect(action.indexOf('allowSubmissionWrite')).toBeGreaterThan(-1);
		expect(action.indexOf('allowSubmissionWrite')).toBeLessThan(action.indexOf('queueSubmission'));
		expect(action.indexOf('allowSubmissionWrite')).toBeLessThan(action.indexOf('resubmitQueued'));
	});

	it('uses reviewed_at as the send-back time for queue rows and Hack Club reviews', () => {
		const close = readFileSync(new URL('./submission-close.ts', import.meta.url), 'utf8');
		expect(close).toContain('row.reviewed_at');
		expect(close).toContain('r.reviewed_at');
		expect(close).toContain('queueResubmitWindow');
		expect(close).toContain('selectedProjectsResubmitWindow');
		expect(close).toContain('submissionsClosedFor');
	});

	it('gates dashboard and hardware ship UI from the server close for that user', () => {
		const dashboard = readFileSync(new URL('../../routes/dashboard/+page.server.ts', import.meta.url), 'utf8');
		const dashboardUi = readFileSync(new URL('../../routes/dashboard/+page.svelte', import.meta.url), 'utf8');
		const hardware = readFileSync(new URL('../../routes/hardware/+page.server.ts', import.meta.url), 'utf8');
		expect(dashboard).toContain('submissionsClosedFor(user.id)');
		expect(dashboardUi).toContain('data.submissionsClosed');
		expect(dashboardUi).not.toContain('remainingUntil(data.serverNow).closed');
		expect(hardware).toContain('submissionsClosedFor(locals.user?.id)');
	});
});

