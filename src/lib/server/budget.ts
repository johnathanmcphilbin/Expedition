import { db } from './db';
import { shopValue, TRAVEL_RATE } from '$lib/data';
import { BUDGET_PER_HOUR_USD } from './payouts';

/** Corrections tied to a review: a reversal (negative) or a later re-approval (positive). */
async function reviewHourCorrections(): Promise<{ user_id: string; amount: number }[]> {
	const rows: { user_id: string; amount: number }[] = [];
	for (let from = 0; ; from += 1000) {
		const { data, error } = await db()
			.from('hour_transactions')
			.select('user_id, amount')
			.eq('type', 'manual_adjustment')
			.not('reference_id', 'is', null)
			.or('note.like.Approval reversed:%,note.like.Hack Club submission approved again after a reversal%')
			.range(from, from + 999);
		if (error) throw new Error(error.message);
		rows.push(...((data ?? []) as { user_id: string; amount: number }[]));
		if (!data || data.length < 1000) break;
	}
	return rows;
}

/**
 * Where the program budget goes. Every approved build hour brings in $8.50.
 * An hour spent in the shop costs what the item's worth ($5/h, so $3.50 is
 * kept); every other approved hour is counted as going to travel at $8/h
 * ($0.50 kept). Reviewer pay and referral rewards come out on top.
 * Real Hack Club accounts only; test accounts never count.
 * Hours taken back by reversing an approval come off the approved total.
 */
export async function programBudget() {
	const [{ data: users }, { data: approved }, { data: claims }, { data: payouts }, { data: referrals }, corrections] = await Promise.all([
		db().from('users').select('id, hackclub_id'),
		db().from('hour_transactions').select('user_id, amount').eq('type', 'checkpoint_approved'),
		db().from('reward_claims').select('user_id, reward_key, hours_cost, status').neq('status', 'cancelled'),
		db().from('review_payouts').select('reviewer_id, amount, usd, paid_as'),
		db().from('referral_rewards').select('referrer_id, referred_id, amount_cents, status').eq('status', 'earned'),
		reviewHourCorrections()
	]);
	const real = new Set((users ?? []).filter((u) => u.hackclub_id?.startsWith('ident!')).map((u) => u.id));
	const r2 = (n: number) => Math.round(n * 100) / 100;

	// Reversed approvals stay in checkpoint_approved (the ledger is append-only)
	// and come back off through the correction row.
	const approvedHours = r2(
		(approved ?? []).filter((t) => real.has(t.user_id)).reduce((s, t) => s + Number(t.amount), 0) +
			corrections.filter((t) => real.has(t.user_id)).reduce((s, t) => s + Number(t.amount), 0)
	);
	const shop = (claims ?? []).filter((c) => real.has(c.user_id));
	const shopHours = r2(shop.reduce((s, c) => s + Number(c.hours_cost), 0));
	// what the items actually cost: the catalogue value, else $5/h
	const shopUsd = r2(shop.reduce((s, c) => s + shopValue(c.reward_key, Number(c.hours_cost)), 0));
	const travelHours = r2(Math.max(0, approvedHours - shopHours));
	const travelUsd = r2(travelHours * TRAVEL_RATE);
	const reviewerUsd = r2(
		(payouts ?? [])
			.filter((p) => real.has(p.reviewer_id))
			.reduce((s, p) => s + (p.paid_as === 'cash' ? Number(p.usd) : Number(p.amount ?? 0) * TRAVEL_RATE), 0)
	);
	const referralUsd = r2(
		(referrals ?? []).filter((r) => real.has(r.referrer_id) && real.has(r.referred_id)).reduce((s, r) => s + r.amount_cents / 100, 0)
	);

	const grossUsd = r2(approvedHours * BUDGET_PER_HOUR_USD);
	const givenUsd = r2(shopUsd + travelUsd + reviewerUsd + referralUsd);
	const keptUsd = r2(grossUsd - givenUsd);
	const pct = (n: number) => (grossUsd ? Math.round((n / grossUsd) * 1000) / 10 : 0);
	return {
		approvedHours,
		grossUsd,
		shop: { hours: shopHours, usd: shopUsd, keptUsd: r2(shopHours * BUDGET_PER_HOUR_USD - shopUsd) },
		travel: { hours: travelHours, usd: travelUsd, keptUsd: r2(travelHours * BUDGET_PER_HOUR_USD - travelUsd) },
		reviewerUsd,
		referralUsd,
		givenUsd,
		keptUsd,
		givenPct: pct(givenUsd),
		keptPct: pct(keptUsd)
	};
}
