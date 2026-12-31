import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLOSES_AT_MS, SUBMISSIONS_CLOSED_MESSAGE } from '$lib/closing';
import { SubmissionsClosedError, assertNewSubmissionsOpen } from './submission-close';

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
});

describe('every participant create path is gated', () => {
	it('blocks new queue inserts after the close, including hardware', () => {
		const queue = readFileSync(new URL('./queue.ts', import.meta.url), 'utf8');
		const insert = queue.slice(
			queue.indexOf('export async function queueSubmission'),
			queue.indexOf('export async function listOwnQueued')
		);
		expect(insert).toContain('expeditionClosed');
		expect(insert).toContain('afterCloseResubmit');
		const resubmit = queue.slice(queue.indexOf('export async function resubmitQueued'));
		expect(resubmit).not.toContain('expeditionClosed');
		expect(resubmit).toContain('resubmitWindowOpen');
		expect(resubmit).toContain('resubmitWindowClosedMessage');
	});

	it('checks the close on the submit form before writing', () => {
		const submit = readFileSync(new URL('../../routes/submit-to-hackclub/+page.server.ts', import.meta.url), 'utf8');
		expect(submit).toContain('allowSubmissionWrite');
		expect(submit).toContain('expeditionClosed');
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
	});
});

