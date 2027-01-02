import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	FRAUD_CHECK_PAY_USD,
	FRAUD_CHECK_PAYEE_EMAIL,
	carriedFraudTickKeys,
	completedFraudCheckCount,
	emailsMatch,
	fraudCheckOwed,
	fraudCheckUsd
} from './payouts';

const carlson = 'carlson-id';
const other = 'other-id';

describe('fraud check pay', () => {
	it('pays $0.30 per completed check', () => {
		expect(FRAUD_CHECK_PAY_USD).toBe(0.3);
		expect(fraudCheckUsd(0)).toBe(0);
		expect(fraudCheckUsd(1)).toBe(0.3);
		expect(fraudCheckUsd(12)).toBe(3.6);
		expect(fraudCheckOwed(12, 5)).toEqual({ owedChecks: 7, owedUsd: 2.1 });
		expect(fraudCheckOwed(3, 10)).toEqual({ owedChecks: 0, owedUsd: 0 });
	});

	it('counts this checker’s ticks and ignores everyone else’s', () => {
		const ticks = [
			{ item_kind: 'new', item_key: 'a', checked_by: carlson, checked_at: '2026-12-01T10:00:00.000Z' },
			{ item_kind: 'hc', item_key: 'recB', checked_by: carlson, checked_at: '2026-12-01T11:00:00.000Z' },
			{ item_kind: 'new', item_key: 'c', checked_by: other, checked_at: '2026-12-01T12:00:00.000Z' },
			{ item_kind: 'new', item_key: 'd', checked_by: null, checked_at: '2026-12-01T13:00:00.000Z' }
		];
		expect(completedFraudCheckCount(ticks, carlson)).toBe(2);
		expect(completedFraudCheckCount(ticks, other)).toBe(1);
	});

	it('does not count a tick copied onto a resubmitted queue row', () => {
		const ticks = [
			{ item_kind: 'new', item_key: 'old-row', checked_by: carlson, checked_at: '2026-12-10T12:00:00.000Z' },
			{ item_kind: 'new', item_key: 'new-row', checked_by: carlson, checked_at: '2026-12-10T12:00:00.000Z' }
		];
		const carried = carriedFraudTickKeys([{ action: 'fraud_tick_carry', target: 'new:new-row' }]);
		expect(completedFraudCheckCount(ticks, carlson, carried)).toBe(1);
		// even without the carry log, the copied timestamp still counts once
		expect(completedFraudCheckCount(ticks, carlson)).toBe(1);
	});

	it('matches Carlson by email, ignoring case', () => {
		expect(FRAUD_CHECK_PAYEE_EMAIL).toBe('dinosaur890123@gmail.com');
		expect(emailsMatch('Dinosaur890123@gmail.com', FRAUD_CHECK_PAYEE_EMAIL)).toBe(true);
		expect(emailsMatch('someone@example.com', FRAUD_CHECK_PAYEE_EMAIL)).toBe(false);
	});

	it('shows the counter on What you owe and on the review page', () => {
		const owedLoad = readFileSync(new URL('../../routes/admin/owed/+page.server.ts', import.meta.url), 'utf8');
		const owedView = readFileSync(new URL('../../routes/admin/owed/+page.svelte', import.meta.url), 'utf8');
		expect(owedLoad).toContain('fraudCheckerPay');
		expect(owedLoad).toContain('fraudCheckersUsd');
		expect(owedView).toContain('Fraud-check cash');
		expect(owedView).toContain('payFraudChecker');
		expect(owedView).toContain('r.checks');

		const reviewLoad = readFileSync(new URL('../../routes/admin/reviews/+page.server.ts', import.meta.url), 'utf8');
		const reviewView = readFileSync(new URL('../../routes/admin/reviews/+page.svelte', import.meta.url), 'utf8');
		expect(reviewLoad).toContain('canFraudCheck(viewer) ? await fraudCheckEarnings(viewer.id)');
		expect(reviewView).toContain('data.fraudChecks');
		expect(reviewView).toContain('each fraud check');

		const migration = readFileSync(new URL('../../../supabase/migrations/0057_fraud_check_settlements.sql', import.meta.url), 'utf8');
		expect(migration).toMatch(/create table if not exists fraud_check_settlements/);
		expect(migration).toMatch(/\$0\.30/);
	});
});
