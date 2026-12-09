import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reversalAirtableNote, reviewWriteFields } from './airtable';
import { reversalConfirmProblem } from './review';

const FEEDBACK_START = '--- Expedition feedback to participant ---';
const FEEDBACK_END = '--- End Expedition feedback to participant ---';

describe('reversing an approval needs a deliberate confirm', () => {
	it('accepts only the checkbox value', () => {
		expect(reversalConfirmProblem('yes')).toBeNull();
		expect(reversalConfirmProblem(null)).toMatch(/confirmation/i);
		expect(reversalConfirmProblem('no')).toMatch(/confirmation/i);
		expect(reversalConfirmProblem('')).toMatch(/confirmation/i);
	});
});

describe('Airtable fields for a review', () => {
	const current = `Hackatime notes\n\n${FEEDBACK_START}\nShip it\n${FEEDBACK_END}`;

	it('leaves override hours alone when a review has no number', () => {
		const fields = reviewWriteFields('Hackatime notes', 'Not yet', null);
		expect(fields).not.toHaveProperty('Optional - Override Hours Spent');
		expect(Object.keys(fields).some((key) => key === 'Optional - Override Hours Spent')).toBe(false);
		expect(fields['Justification - Additional Justification']).toContain('Not yet');
		expect(fields['Justification - Additional Justification']).toContain('Hackatime notes');
	});

	it('writes a positive hour count the way an approval does', () => {
		const fields = reviewWriteFields('Hackatime notes', 'Looks good', 4.5);
		expect(fields['Optional - Override Hours Spent']).toBe(4.5);
		expect(fields['Justification - Additional Justification']).toContain('Looks good');
	});

	it('zeros override hours and replaces the approval text', () => {
		const note = reversalAirtableNote('double dipping');
		const fields = reviewWriteFields(current, note, 0);
		expect(fields['Optional - Override Hours Spent']).toBe(0);
		const text = String(fields['Justification - Additional Justification']);
		expect(text).toContain('Hackatime notes');
		expect(text).toContain('double dipping');
		expect(text).toContain('not approved');
		expect(text).not.toContain('Ship it');
		expect(fields['Optional - Override Hours Spent Justification']).toBeNull();
	});

	it('replaces that reversal note with the rejection they write next', () => {
		const reversed = String(reviewWriteFields(current, reversalAirtableNote('fraud'), 0)['Justification - Additional Justification']);
		const rejected = reviewWriteFields(reversed, 'This submission was rejected: it double-dips hours we already approved.', 0);
		const text = String(rejected['Justification - Additional Justification']);
		expect(rejected['Optional - Override Hours Spent']).toBe(0);
		expect(text).toContain('double-dips');
		expect(text).not.toContain('Ship it');
		expect(text).not.toContain('Approval reversed');
		expect(text).toContain('Hackatime notes');
	});
});

describe('migration 0051', () => {
	const sql = readFileSync(new URL('../../../supabase/migrations/0051_reverse_approved_review.sql', import.meta.url), 'utf8');

	it('corrects the ledger instead of deleting the credit', () => {
		expect(sql).toMatch(/insert into hour_transactions[\s\S]*'manual_adjustment'/);
		expect(sql).toMatch(/Approval reversed:/);
		expect(sql).not.toMatch(/\bdelete\s+from\s+hour_transactions\b/i);
		expect(sql).not.toMatch(/\bupdate\s+hour_transactions\b/i);
		expect(sql).toMatch(/hour_transactions is append-only|original credit stays|checkpoint row itself is left/i);
	});

	it('is admin-only, records the previous decision, and only accepts an approval', () => {
		expect(sql).toMatch(/v_role <> 'admin'/);
		expect(sql).toMatch(/only an approved review can be reversed/);
		expect(sql).toMatch(/insert into admin_actions[\s\S]*'reverse_approved_review'/);
		expect(sql).toMatch(/previous decision approved/);
		expect(sql).toMatch(/a reason is required/);
		expect(sql).not.toMatch(/create or replace function reopen_review/);
	});

	it('keeps the first approval path and the terminal guard', () => {
		expect(sql).toMatch(/review already %/);
		expect(sql).toMatch(/'checkpoint_approved', p_review_id, 'Hack Club submission approved'/);
		expect(sql).toMatch(/Hack Club submission approved again after a reversal/);
		expect(sql).toMatch(/status = 'pending'/);
	});

	it('counts a review correction against expedition hours', () => {
		expect(sql).toMatch(/user_expedition_progress/);
		expect(sql).toMatch(/reference_id is not null/);
		expect(sql).toMatch(/reference_id in \(select id from submission_reviews\)/);
		expect(sql).toMatch(/user_hour_balances/);
	});
});
