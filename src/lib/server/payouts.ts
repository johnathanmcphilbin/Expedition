import { db } from './db';
import type { UserRow } from './database.types';
import { isReviewerOnly } from './guards';
import { TRAVEL_RATE } from '$lib/data';

/** Program budget per approved build hour. */
export const BUDGET_PER_HOUR_USD = 8.5;

/** What a non-admin reviewer earns for approving a submission... */
export const APPROVE_PAY_USD = 1;
/** ...and for sending one back, with changes requested or rejected. */
export const SEND_BACK_PAY_USD = 0.75;

/** What deciding a submission pays. */
export const reviewPayFor = (approved: boolean) => (approved ? APPROVE_PAY_USD : SEND_BACK_PAY_USD);

/** What a fraud checker earns for each completed fraud check, paid in cash. */
export const FRAUD_CHECK_PAY_USD = 0.3;

/** Carlson Huang: always listed on What you owe, even before his first check. */
export const FRAUD_CHECK_PAYEE_EMAIL = 'dinosaur890123@gmail.com';

const cents = (n: number) => Math.round(n * 100) / 100;

export type FraudTickPayRow = {
	item_kind: string;
	item_key: string;
	checked_by: string | null;
	checked_at: string;
};

/**
 * How many fraud checks this person completed.
 *
 * `fraud_ticks` is the live record of who ticked. A resubmit that inserts a
 * new queue row copies the original tick (same checker and time), so those
 * copies are not extra checks. Carry targets from `admin_actions` are
 * dropped, and remaining rows that share a checker and timestamp count once.
 */
export function completedFraudCheckCount(
	ticks: readonly FraudTickPayRow[],
	checkerId: string,
	carriedKeys: ReadonlySet<string> = new Set()
): number {
	const seenAt = new Set<string>();
	let n = 0;
	const mine = ticks
		.filter((t) => t.checked_by === checkerId)
		.slice()
		.sort((a, b) => a.checked_at.localeCompare(b.checked_at) || a.item_key.localeCompare(b.item_key));
	for (const tick of mine) {
		const key = `${tick.item_kind}:${tick.item_key}`;
		if (carriedKeys.has(key) || carriedKeys.has(tick.item_key)) continue;
		if (seenAt.has(tick.checked_at)) continue;
		seenAt.add(tick.checked_at);
		n++;
	}
	return n;
}

/** Carry targets are stored as `new:<queue id>` on fraud_tick_carry actions. */
export function carriedFraudTickKeys(actions: readonly { action: string; target: string | null }[]): Set<string> {
	const keys = new Set<string>();
	for (const row of actions) {
		if (row.action !== 'fraud_tick_carry' || !row.target) continue;
		keys.add(row.target);
		const colon = row.target.indexOf(':');
		if (colon >= 0) keys.add(row.target.slice(colon + 1));
	}
	return keys;
}

export function fraudCheckUsd(checks: number): number {
	return cents(Math.max(0, checks) * FRAUD_CHECK_PAY_USD);
}

export function fraudCheckOwed(completed: number, paidChecks: number): { owedChecks: number; owedUsd: number } {
	const owedChecks = Math.max(0, completed - Math.max(0, paidChecks));
	return { owedChecks, owedUsd: fraudCheckUsd(owedChecks) };
}

export function emailsMatch(left: string | null | undefined, right: string | null | undefined): boolean {
	return !!left && !!right && left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * Pay a reviewer for a decision on a submission that was waiting for one.
 * Every round counts: a resubmission puts it back to waiting, so the next
 * decision pays again. Changing an already-decided submission (no new
 * round) doesn't, so decisions can't be flipped back and forth for pay.
 * `round` identifies the waiting period (the row's updated_at before the
 * decision), so a double click within one round still pays once.
 *
 * Approving pays $1.00; requesting changes or rejecting pays $0.75.
 *
 * The ledger keeps two decimals, so each payout is the difference between
 * their running totals in hours: 0.19, 0.18, 0.19, 0.19… never drifting off
 * what they've earned in dollars.
 */
export async function payForReview(
	reviewer: UserRow,
	kind: 'hc' | 'new',
	key: string,
	project: string,
	wasWaiting: boolean,
	round: string,
	approved: boolean
): Promise<void> {
	if (!isReviewerOnly(reviewer) || !wasWaiting) return;
	const roundKey = `${key}@${round}`;
	const usd = reviewPayFor(approved);

	// paid in cash by an organiser: record it as owed, credit no hours
	if (reviewer.review_pay === 'cash') {
		await db()
			.from('review_payouts')
			.upsert(
				{ item_kind: kind, item_key: roundKey, reviewer_id: reviewer.id, paid_as: 'cash', usd },
				{ onConflict: 'item_kind,item_key', ignoreDuplicates: true }
			);
		return;
	}

	// claim the payout first: a second request for the same round stops here
	const { data: claimed, error } = await db()
		.from('review_payouts')
		.upsert({ item_kind: kind, item_key: roundKey, reviewer_id: reviewer.id, usd }, { onConflict: 'item_kind,item_key', ignoreDuplicates: true })
		.select('item_key');
	if (error) throw new Error(`Couldn't record review payout: ${error.message}`);
	if (!claimed?.length) return;

	const { data: mine } = await db().from('review_payouts').select('usd').eq('reviewer_id', reviewer.id);
	const totalUsd = (mine ?? []).reduce((t, r) => t + Number(r.usd), 0) || usd;
	const amount = cents(cents(totalUsd / TRAVEL_RATE) - cents((totalUsd - usd) / TRAVEL_RATE));

	const tx = await db()
		.from('hour_transactions')
		.insert({ user_id: reviewer.id, amount, type: 'manual_adjustment', note: `Review reward ($${usd.toFixed(2)}): ${project}`.slice(0, 500) });
	if (tx.error) {
		// undo the claim so the next decision can pay it
		await db().from('review_payouts').delete().eq('item_kind', kind).eq('item_key', roundKey);
		throw new Error(`Couldn't pay for review: ${tx.error.message}`);
	}
	await db().from('review_payouts').update({ amount }).eq('item_kind', kind).eq('item_key', roundKey);
}

/** How many reviews someone has been paid for, and the total. */
export async function reviewEarnings(reviewerId: string): Promise<{ reviews: number; usd: number }> {
	const { data } = await db().from('review_payouts').select('usd').eq('reviewer_id', reviewerId);
	return { reviews: data?.length ?? 0, usd: cents((data ?? []).reduce((t, r) => t + Number(r.usd), 0)) };
}

/** What each reviewer has earned, how it was paid, and the cash still owed. */
export async function reviewerPay() {
	const [{ data: staff }, { data: rows }, { data: approvals }, { data: testAccounts }] = await Promise.all([
		db().from('users').select('id, display_name, role, review_pay').in('role', ['reviewer', 'admin']),
		db().from('review_payouts').select('reviewer_id, amount, usd, paid_as, cash_paid_at'),
		// every approval (both review paths) lands here with who approved it
		db().from('submission_reviews').select('reviewer_id, approved_hours').eq('status', 'approved').not('reviewer_id', 'is', null),
		db().from('users').select('id').not('hackclub_id', 'like', 'ident!%')
	]);
	const test = new Set((testAccounts ?? []).map((u) => u.id));
	const ids = new Set([
		...(staff ?? []).map((s) => s.id),
		...(rows ?? []).map((r) => r.reviewer_id),
		...(approvals ?? []).map((a) => a.reviewer_id as string)
	]);
	return [...ids]
		.filter((id) => !test.has(id))
		.map((id) => {
			const who = (staff ?? []).find((s) => s.id === id);
			const mine = (rows ?? []).filter((r) => r.reviewer_id === id);
			const hoursRows = mine.filter((r) => r.paid_as !== 'cash');
			const cashRows = mine.filter((r) => r.paid_as === 'cash');
			const hours = Math.round(hoursRows.reduce((t, r) => t + Number(r.amount ?? 0), 0) * 100) / 100;
			const usdOf = (rs: typeof mine) => cents(rs.reduce((t, r) => t + Number(r.usd), 0));
			const cashEarnedUsd = usdOf(cashRows);
			const cashPaidUsd = usdOf(cashRows.filter((r) => r.cash_paid_at));
			const approvedHours =
				Math.round((approvals ?? []).filter((a) => a.reviewer_id === id).reduce((t, a) => t + Number(a.approved_hours ?? 0), 0) * 100) / 100;
			return {
				approvedHours,
				// program budget those approvals bring in, at $8.50 per approved hour
				budgetUsd: Math.round(approvedHours * BUDGET_PER_HOUR_USD * 100) / 100,
				id,
				name: who?.display_name ?? 'Former reviewer',
				pay: (who?.review_pay ?? 'hours') as 'hours' | 'cash',
				reviews: mine.length,
				hours,
				hoursUsd: Math.round(hours * TRAVEL_RATE * 100) / 100,
				cashEarnedUsd,
				cashPaidUsd,
				owedUsd: cents(cashEarnedUsd - cashPaidUsd)
			};
		})
		.filter((r) => r.reviews > 0 || r.approvedHours > 0 || r.pay === 'cash')
		.sort((a, b) => b.owedUsd - a.owedUsd || b.budgetUsd - a.budgetUsd || b.reviews - a.reviews);
}

type FraudPayUser = { id: string; display_name: string | null; email: string | null };

export type FraudCheckerPay = {
	id: string;
	name: string;
	email: string | null;
	checks: number;
	earnedUsd: number;
	paidChecks: number;
	paidUsd: number;
	owedChecks: number;
	owedUsd: number;
};

async function loadFraudTicks() {
	const [{ data: ticks, error: tickError }, { data: carries, error: carryError }] = await Promise.all([
		db().from('fraud_ticks').select('item_kind, item_key, checked_by, checked_at'),
		db().from('admin_actions').select('action, target').eq('action', 'fraud_tick_carry')
	]);
	if (tickError) throw new Error(`Couldn't read fraud checks: ${tickError.message}`);
	if (carryError) throw new Error(`Couldn't read fraud-check carries: ${carryError.message}`);
	return {
		ticks: (ticks ?? []) as FraudTickPayRow[],
		carried: carriedFraudTickKeys(carries ?? [])
	};
}

async function loadFraudPaySources() {
	const [{ ticks, carried }, { data: settlements, error: settleError }, { data: users, error: userError }] = await Promise.all([
		loadFraudTicks(),
		db().from('fraud_check_settlements').select('checker_id, checks, usd'),
		db().from('users').select('id, display_name, email')
	]);
	if (settleError) throw new Error(`Couldn't read fraud-check settlements: ${settleError.message}`);
	if (userError) throw new Error(`Couldn't read users: ${userError.message}`);
	return {
		ticks,
		carried,
		settlements: settlements ?? [],
		users: (users ?? []) as FraudPayUser[]
	};
}

function payForChecker(
	user: FraudPayUser,
	ticks: readonly FraudTickPayRow[],
	carried: ReadonlySet<string>,
	settlements: readonly { checker_id: string; checks: number; usd: number }[]
): FraudCheckerPay {
	const checks = completedFraudCheckCount(ticks, user.id, carried);
	const mine = settlements.filter((s) => s.checker_id === user.id);
	const paidChecks = mine.reduce((t, s) => t + Number(s.checks), 0);
	const paidUsd = cents(mine.reduce((t, s) => t + Number(s.usd), 0));
	const { owedChecks, owedUsd } = fraudCheckOwed(checks, paidChecks);
	return {
		id: user.id,
		name: user.display_name ?? 'Unnamed',
		email: user.email,
		checks,
		earnedUsd: fraudCheckUsd(checks),
		paidChecks,
		paidUsd,
		owedChecks,
		owedUsd
	};
}

/** Count and cash for one fraud checker, from their ticks and settlements. */
export async function fraudCheckEarnings(checkerId: string): Promise<{ checks: number; usd: number; rate: number }> {
	const { ticks, carried } = await loadFraudTicks();
	const checks = completedFraudCheckCount(ticks, checkerId, carried);
	return { checks, usd: fraudCheckUsd(checks), rate: FRAUD_CHECK_PAY_USD };
}

/**
 * Fraud checkers on What you owe: anyone with completed checks, plus Carlson
 * even at zero so his counter is always visible. Amounts are live tick
 * counts at $0.30, less anything already marked paid.
 */
export async function fraudCheckerPay(): Promise<FraudCheckerPay[]> {
	const { ticks, carried, settlements, users } = await loadFraudPaySources();
	const byId = new Map(users.map((u) => [u.id, u]));
	const ids = new Set<string>();
	for (const tick of ticks) if (tick.checked_by) ids.add(tick.checked_by);
	for (const user of users) if (emailsMatch(user.email, FRAUD_CHECK_PAYEE_EMAIL)) ids.add(user.id);

	return [...ids]
		.map((id) => {
			const user = byId.get(id) ?? { id, display_name: 'Former checker', email: null };
			return payForChecker(user, ticks, carried, settlements);
		})
		.filter((row) => row.checks > 0 || emailsMatch(row.email, FRAUD_CHECK_PAYEE_EMAIL))
		.sort((a, b) => b.owedUsd - a.owedUsd || b.checks - a.checks || a.name.localeCompare(b.name));
}

/** Record that an organiser has paid a fraud checker everything they're owed. */
export async function markFraudCheckerPaid(checkerId: string, paidBy: string): Promise<{ checks: number; usd: number }> {
	const { ticks, carried, settlements, users } = await loadFraudPaySources();
	const user = users.find((u) => u.id === checkerId) ?? { id: checkerId, display_name: null, email: null };
	const row = payForChecker(user, ticks, carried, settlements);
	if (row.owedChecks <= 0) return { checks: 0, usd: 0 };
	const { error } = await db().from('fraud_check_settlements').insert({
		checker_id: checkerId,
		checks: row.owedChecks,
		usd: row.owedUsd,
		paid_by: paidBy
	});
	if (error) throw new Error(`Couldn't mark fraud checks paid: ${error.message}`);
	return { checks: row.owedChecks, usd: row.owedUsd };
}

/** Record that an organiser has paid a cash reviewer everything they're owed. */
export async function markReviewerPaid(reviewerId: string): Promise<number> {
	const { data } = await db()
		.from('review_payouts')
		.update({ cash_paid_at: new Date().toISOString() })
		.eq('reviewer_id', reviewerId)
		.eq('paid_as', 'cash')
		.is('cash_paid_at', null)
		.select('item_key');
	return data?.length ?? 0;
}
