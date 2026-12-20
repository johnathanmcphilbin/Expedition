import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { airtableResendProblem, heldEditBlock, heldFieldProblem, rejectHeldEdit } from './approval-checks';
import { canAdminCheck, canFraudCheck } from './guards';

const checker = { id: 'checker', role: 'reviewer' as const, can_admin_check: true };
const plain = { id: 'plain', role: 'reviewer' as const, can_admin_check: false };
const admin = { id: 'admin', role: 'admin' as const, can_admin_check: false };

describe('admin check edits', () => {
	it('lets an admin or a checker save fields on a held approval and blocks everyone else', () => {
		expect(rejectHeldEdit(true, true, true)).toBeNull();
		expect(rejectHeldEdit(true, false, false)).toBeNull();
		expect(rejectHeldEdit(false, false, true)).toBeNull();

		const blocked = "This one's waiting on an admin's check.";
		expect(rejectHeldEdit(false, true, true)).toBe(blocked);
		// approving, rejecting, or sending back still goes through the check buttons
		expect(rejectHeldEdit(true, true, false)).toBe(blocked);
	});

	it('lets a checker edit someone else’s hold and refuses their own', () => {
		expect(canAdminCheck(admin)).toBe(true);
		expect(canAdminCheck(checker)).toBe(true);
		expect(canAdminCheck(plain)).toBe(false);
		expect(canAdminCheck({ role: 'participant', can_admin_check: true })).toBe(false);
	});

	it('lets an admin or a can_fraud_check user tick fraud, and nobody else', () => {
		expect(canFraudCheck(admin)).toBe(true);
		expect(canFraudCheck({ role: 'admin', can_fraud_check: false })).toBe(true);
		expect(canFraudCheck({ role: 'reviewer', can_fraud_check: true })).toBe(true);
		expect(canFraudCheck({ role: 'reviewer', can_fraud_check: false })).toBe(false);
		expect(canFraudCheck({ role: 'reviewer' })).toBe(false);
		expect(canFraudCheck({ role: 'participant', can_fraud_check: true })).toBe(false);
		expect(canFraudCheck({ role: 'participant', can_fraud_check: false })).toBe(false);

		const page = readFileSync(new URL('../../../src/routes/admin/reviews/+page.server.ts', import.meta.url), 'utf8');
		const tick = page.slice(page.indexOf('fraudTick:'), page.indexOf('flag: async'));
		expect(tick).toContain('requireFraudCheck');
		expect(tick).not.toContain('requireAdmin');
		const view = readFileSync(new URL('../../../src/routes/admin/reviews/+page.svelte', import.meta.url), 'utf8');
		const panel = view.slice(view.indexOf('snippet flagPanel'), view.indexOf('snippet statsView') === -1 ? view.indexOf('data.selectedFlag') : view.indexOf('Flagged as possible fraud'));
		expect(panel).toContain('data.canFraudCheck');
		expect(panel).toContain('Mark as fraud checked');
		expect(panel).not.toContain('data.isAdmin');
		const migration = readFileSync(new URL('../../../supabase/migrations/0054_can_fraud_check.sql', import.meta.url), 'utf8');
		expect(migration).toMatch(/can_fraud_check boolean not null default false/);

		expect(heldEditBlock(checker, { approved_by: 'other' }, true)).toBeNull();
		expect(heldEditBlock(checker, { approved_by: checker.id }, true)).toMatch(/own decision/i);
		expect(heldEditBlock(admin, { approved_by: admin.id }, true)).toBeNull();
		expect(heldEditBlock(plain, { approved_by: 'other' }, true)).toMatch(/waiting/i);
		expect(heldEditBlock(checker, null, true)).toBeNull();
	});

	it('refuses to publish held or unapproved hours through an Airtable resend', () => {
		expect(airtableResendProblem('approved', false)).toBeNull();
		expect(airtableResendProblem('approved', true)).toMatch(/waiting/i);
		expect(airtableResendProblem('in_review', false)).toMatch(/isn't approved/i);
		expect(airtableResendProblem('pending', false)).toMatch(/isn't approved/i);
		expect(airtableResendProblem(null, false)).toMatch(/isn't approved/i);
	});

	it('keeps hours and feedback valid, since clearing the check sends them', () => {
		expect(heldFieldProblem(4, 'Looks good.')).toBeNull();
		expect(heldFieldProblem(null, 'Looks good.')).toMatch(/hours/i);
		expect(heldFieldProblem(0, 'Looks good.')).toMatch(/hours/i);
		expect(heldFieldProblem(-1, 'Looks good.')).toMatch(/hours/i);
		expect(heldFieldProblem(2, null)).toMatch(/feedback/i);
		expect(heldFieldProblem(2, '   ')).toMatch(/feedback/i);
	});
});

describe('checker permission in the migration and the one-off', () => {
	const migration = readFileSync(new URL('../../../supabase/migrations/0052_pending_roles_and_admin_check.sql', import.meta.url), 'utf8');
	const oneoff = readFileSync(new URL('../../../supabase/oneoff/20261210_reviewers.sql', import.meta.url), 'utf8');
	const guards = readFileSync(new URL('./guards.ts', import.meta.url), 'utf8');

	it('keeps the release rule in the database, and never grants admin from a pending role', () => {
		expect(migration).toMatch(/can_admin_check/);
		expect(migration).toMatch(/cannot check your own decision/);
		expect(migration).toMatch(/role = 'reviewer' and v_flag/);
		expect(migration).toMatch(/pending_roles_reviewer_only check \(role = 'reviewer'\)/);
		expect(migration).not.toMatch(/role = 'admin'/);
		expect(migration).toMatch(/take_approval_check/);
	});

	it('checks a referral before a held autosave writes the backing row', () => {
		const page = readFileSync(new URL('../../../src/routes/admin/reviews/+page.server.ts', import.meta.url), 'utf8');
		const autosave = page.slice(page.indexOf('autosave:'), page.indexOf('resendAirtable:'));
		const queued = autosave.slice(autosave.indexOf("kind === 'new'"), autosave.indexOf("kind === 'hc'"));
		const sent = autosave.slice(autosave.indexOf("kind === 'hc'"));
		expect(queued.indexOf('referredBy')).toBeGreaterThan(-1);
		expect(queued.indexOf('referredBy')).toBeLessThan(queued.indexOf("from('submission_queue')"));
		expect(queued.indexOf('updateHeldCheck')).toBeLessThan(queued.indexOf("from('submission_queue')"));
		expect(sent.indexOf('referredBy')).toBeLessThan(sent.indexOf('getOrCreateReview'));
		const reviewUpdate = sent.search(/\.from\('submission_reviews'\)\s*\.update/);
		expect(reviewUpdate).toBeGreaterThan(-1);
		expect(sent.indexOf('updateHeldCheck')).toBeLessThan(reviewUpdate);
		const resend = page.slice(page.indexOf('resendAirtable:'), page.indexOf('clearCheck:'));
		expect(resend.indexOf('airtableResendProblem')).toBeGreaterThan(-1);
		expect(resend.indexOf('airtableResendProblem')).toBeLessThan(resend.indexOf('writeReviewToAirtable'));
	});

	it('grants the Shadow user id from the review-name map, and prints no address', () => {
		const ids = [...guards.matchAll(/'([0-9a-f-]{36})': 'Shadow'/g)].map((m) => m[1]);
		expect(ids).toEqual(['b7226136-59a6-4680-8a4a-67434caa2953']);
		expect(oneoff).toContain(ids[0]);
		expect(oneoff).toMatch(/begin;/);
		expect(oneoff).toMatch(/commit;/);
		expect(oneoff).toMatch(/on conflict \(email\) do update/);
		expect(oneoff).not.toMatch(/set role = 'admin'/);
		const notices = oneoff.match(/raise notice[\s\S]*?;/gi) ?? [];
		expect(notices.length).toBeGreaterThan(0);
		for (const notice of notices) expect(notice).not.toMatch(/@/);
		const selected = oneoff.slice(oneoff.lastIndexOf('select kind'));
		expect(selected).not.toMatch(/email/);
		expect(selected).toMatch(/id, role, review_needs_check, can_admin_check, action/);
	});
});
