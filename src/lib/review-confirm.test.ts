import { describe, expect, it } from 'vitest';
import { confirmLine, focusConfirmAfterOpen, reviewDecision } from './review-confirm';

describe('review confirmation', () => {
	it('asks before approve and reject, and lets drafts through', () => {
		expect(reviewDecision({ name: 'decision', value: 'approve', confirm: null })).toBe('approve');
		expect(reviewDecision({ name: 'status', value: 'approved', confirm: null })).toBe('approve');
		expect(reviewDecision({ name: null, value: null, confirm: 'approve' })).toBe('approve');
		expect(reviewDecision({ name: 'decision', value: 'rejected', confirm: null })).toBe('reject');
		expect(reviewDecision({ name: 'status', value: 'rejected', confirm: null })).toBe('reject');
		expect(reviewDecision({ name: 'decision', value: 'draft', confirm: null })).toBeNull();
		expect(reviewDecision({ name: 'decision', value: 'changes_requested', confirm: null })).toBeNull();
		expect(reviewDecision({ name: 'status', value: 'pending', confirm: null })).toBeNull();
	});

	it('focuses Confirm only after a pointer click, not after Enter', () => {
		expect(focusConfirmAfterOpen(1)).toBe(true);
		expect(focusConfirmAfterOpen(0)).toBe(false);
	});

	it('names the project and the hours', () => {
		expect(confirmLine('approve', 'Lamp', '5')).toBe('Are you sure? Approve Lamp for 5h');
		expect(confirmLine('approve', 'Lamp', '2.5')).toBe('Are you sure? Approve Lamp for 2.5h');
		expect(confirmLine('approve', '  ', '')).toBe('Are you sure? Approve this project?');
		expect(confirmLine('reject', 'Lamp', '')).toBe('Are you sure? Reject Lamp?');
	});
});
