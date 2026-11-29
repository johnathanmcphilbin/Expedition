import { isBannedParticipant, setParticipantBan } from '$lib/server/ban';
import { listOrigins, backfillOrigins } from '$lib/server/origins';
import { reviewerPay, markReviewerPaid, APPROVE_PAY_USD, SEND_BACK_PAY_USD } from '$lib/server/payouts';
import { programBudget } from '$lib/server/budget';
import { logAdminAction } from '$lib/server/referrals';
import { estimateTrip } from '$lib/travel-estimates';
import { TRAVEL_CAP_HOURS, VISA_CLAIM_HOURS, hoursToQualify } from '$lib/data';
import { countryName } from '$lib/server/geo';
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { requireAdmin } from '$lib/server/guards';
import {
	listUsersWithBalances,
	grantHours,
	countPendingReviews,
	listAllClaims,
	fulfilClaim,
	cancelClaim,
	setTravelLock,
	listAllTravelBuckets
} from '$lib/server/queries';
import { countAwaitingModeration } from '$lib/server/checkpoints';
import { countQueuePending } from '$lib/server/queue';
import { getActivityStats, getDailyActive, getOverviewStats, getReviewAnalytics } from '$lib/server/stats';
import { signedHours, text, oneOf, uuid, ValidationError } from '$lib/server/validate';
import { db } from '$lib/server/db';

// travel moves need a bucket and go through move_travel_hours, not here
const GRANT_TYPES = ['manual_adjustment', 'reward_claimed'] as const;

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	const [users, pendingOld, pendingNew, claims, buckets, sharedWaiting, overview, progress, subs, approvedReviews, origins] = await Promise.all([
		listUsersWithBalances(),
		countPendingReviews(),
		countQueuePending(),
		listAllClaims(),
		listAllTravelBuckets(),
		countAwaitingModeration(),
		getOverviewStats(),
		// approved build hours only (checkpoint_approved), same figure as the 40h milestone
		db().from('user_expedition_progress').select('user_id, hours_earned'),
		db().from('hackclub_submissions').select('user_id, email, airtable_created_at').order('airtable_created_at', { ascending: false }),
		db()
			.from('submission_reviews')
			.select('user_id, hackatime_project, hackatime_projects, approved_hours, reviewed_at')
			.eq('status', 'approved')
			.order('reviewed_at', { ascending: true }),
		listOrigins()
	]);

	const { data: visaClaims } = await db()
		.from('travel_claims')
		.select('user_id, status, usd, requested_at')
		.eq('bucket', 'visa')
		.neq('status', 'withdrawn')
		.order('requested_at', { ascending: false });

	const { data: approvedClaims } = await db().from('qualification_claims').select('user_id, trip_cost_usd').eq('status', 'approved');
	const claimCost = new Map((approvedClaims ?? []).map((c) => [c.user_id, c.trip_cost_usd]));

	// ---- getting people to Dublin: everyone we have an airport for
	const bannedIds = new Set(users.filter((u) => isBannedParticipant(u)).map((u) => u.id));
	const tripBy = new Map(
		origins.filter((o) => !bannedIds.has(o.user_id)).map((o) => [o.user_id, { ...estimateTrip(o), country: countryName(o.country_code) }])
	);
	const byCountry = new Map<string, { country: string; people: number; airports: Map<string, number>; flights: number; visa: number | null; total: number }>();
	for (const t of tripBy.values()) {
		const key = t.country ?? 'Unknown';
		const c = byCountry.get(key) ?? { country: key, people: 0, airports: new Map(), flights: 0, visa: t.visa, total: 0 };
		c.people++;
		c.airports.set(t.airport, (c.airports.get(t.airport) ?? 0) + 1);
		c.flights += t.flight;
		c.total += t.total;
		byCountry.set(key, c);
	}
	const travel = {
		people: tripBy.size,
		total: [...tripBy.values()].reduce((s, t) => s + t.total, 0),
		visaUnknown: [...tripBy.values()].filter((t) => t.visa === null).length,
		countries: [...byCountry.values()]
			.map((c) => ({
				country: c.country,
				people: c.people,
				airports: [...c.airports.entries()].sort((a, b) => b[1] - a[1]).map(([code, n]) => ({ code, n })),
				avgFlight: Math.round(c.flights / c.people),
				visa: c.visa,
				total: c.total
			}))
			.sort((a, b) => b.total - a.total)
	};

	// what each person's approved hours came from
	const projectsBy = new Map<string, { name: string; hours: number }[]>();
	for (const r of approvedReviews.data ?? []) {
		const list = projectsBy.get(r.user_id) ?? [];
		list.push({
			name: (r.hackatime_projects?.length ? r.hackatime_projects : [r.hackatime_project]).join(' + '),
			hours: Number(r.approved_hours ?? 0)
		});
		projectsBy.set(r.user_id, list);
	}

	const travelBuckets = Object.fromEntries(buckets.map((b) => [b.user_id, b]));
	const approvedBy = new Map((progress.data ?? []).map((p) => [p.user_id as string, Number(p.hours_earned)]));
	const typedEmail = new Map<string, string>();
	for (const s of subs.data ?? []) if (s.user_id && s.email && !typedEmail.has(s.user_id)) typedEmail.set(s.user_id, s.email);

	// Everyone with approved hours or a known home airport: their balance and
	// how far they are from qualifying for the Dublin travel stipend.
	const builders = users
		.filter((u) => !bannedIds.has(u.id) && u.hackclub_id.startsWith('ident!') && ((approvedBy.get(u.id) ?? 0) > 0 || tripBy.has(u.id)))
		.map((u) => {
			const approved = approvedBy.get(u.id) ?? 0;
			const live = claims.filter((c) => c.user_id === u.id && c.status !== 'cancelled');
			const rewards = live.reduce((sum, c) => sum + Number(c.hours_cost), 0);
			const travel = Number(u.balance.hours_travel);
			const available = Number(u.balance.hours_available);
			const round = (n: number) => Math.round(n * 100) / 100;
			return {
				id: u.id,
				name: u.display_name ?? 'Unnamed',
				email: u.email ?? typedEmail.get(u.id) ?? null,
				approved,
				projects: projectsBy.get(u.id) ?? [],
				trip: tripBy.get(u.id) ?? null,
				// approved hours needed: half their flight at TRAVEL_RATE, never more than 40;
				// with no flight estimate yet, assume the 40h maximum
				// a confirmed qualification claim (their real trip cost) beats the estimate
				target: claimCost.has(u.id) ? hoursToQualify(claimCost.get(u.id)!) : (tripBy.get(u.id)?.hoursToQualify ?? TRAVEL_CAP_HOURS),
				targetKnown: tripBy.has(u.id),
				rewards: round(rewards),
				rewardItems: live.map((c) => ({ name: c.reward_name, status: c.status })),
				travel,
				travelLocked: !!u.travel_locked_at,
				cantCome: u.cant_come ?? null,
				canBan: u.role === 'participant',
				buckets: travelBuckets[u.id] ?? null,
				available,
				// anything the ledger has that isn't approval / claims / travel
				adjustments: round(available - (approved - rewards - travel))
			};
		})
		.map((b) => ({ ...b, remaining: Math.max(0, Math.round((b.target - b.approved) * 100) / 100) }))
		// qualified first, then whoever is closest
		.sort((a, b) => a.remaining - b.remaining || b.approved - a.approved);

	// everyone with enough approved hours to claim visa money, most hours first
	const visaReady = builders
		.filter((b) => b.approved >= VISA_CLAIM_HOURS)
		.map((b) => ({
			id: b.id,
			name: b.name,
			email: b.email,
			approved: b.approved,
			country: b.trip?.country ?? null,
			visa: b.trip ? b.trip.visa : null,
			// their latest visa claim, if they've made one
			claim: (visaClaims ?? []).find((c) => c.user_id === b.id) ?? null
		}))
		.sort((a, b) => b.approved - a.approved);

	const { data: reviewers } = await db()
		.from('users')
		// all columns, so this still loads before review_needs_check exists
		.select('*')
		.eq('role', 'reviewer')
		.order('display_name');

	const bannedPeople = users
		.filter((u) => isBannedParticipant(u))
		.map((u) => ({
			id: u.id,
			name: u.display_name ?? 'Unnamed',
			email: u.email,
			reason: u.banned_reason ?? '',
			bannedAt: u.banned_at ?? null
		}))
		.sort((a, b) => (b.bannedAt ?? '').localeCompare(a.bannedAt ?? ''));

	return {
		bannedPeople,
		visaReady,
		visaHours: VISA_CLAIM_HOURS,
		reviewers: (reviewers ?? []).map((r) => ({
			id: r.id,
			display_name: r.display_name,
			email: r.email,
			review_pay: r.review_pay,
			needsCheck: !!r.review_needs_check
		})),
		reviewRates: { approve: APPROVE_PAY_USD, sendBack: SEND_BACK_PAY_USD },
		reviewerPay: await reviewerPay(),
		budget: await programBudget(),
		users,
		builders,
		pendingReviews: pendingOld + pendingNew,
		claims,
		travelBuckets,
		sharedWaiting,
		overview,
		travel,
		analytics: getReviewAnalytics().catch((e) => {
			console.error('review analytics', e);
			return null;
		}),
		// streamed: the page renders straight away and this fills in when
		// every builder's Hackatime has answered
		activity: getActivityStats().catch((e) => {
			console.error('activity stats', e);
			return null;
		}),
		// streamed too: the first load asks Hackatime for 30 days per builder
		dailyActive: getDailyActive().catch((e) => {
			console.error('daily active', e);
			return null;
		})
	};
};

export const actions: Actions = {
	/**
	 * Make someone a reviewer by the email they sign in with. They need an
	 * account first (one sign-in), and admins are left as they are.
	 */
	addReviewer: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const email = String(form.get('email') ?? '').trim().toLowerCase();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return fail(400, { reviewerMessage: 'That doesn’t look like an email.' });
		const pay = form.get('review_pay') === 'cash' ? 'cash' : 'hours';
		const needsCheck = form.get('needs_check') === 'on';
		// case-insensitive, with % and _ taken literally
		const { data: found } = await db().from('users').select('id, role, display_name').ilike('email', email.replace(/[\\%_]/g, '\\$&'));
		const user = found?.[0];
		if (!user) return fail(404, { reviewerMessage: `No account for ${email} yet. They need to sign in to Expedition once, then add them again.` });
		if (user.role === 'admin') return fail(409, { reviewerMessage: `${user.display_name ?? email} is an admin, so they can already review.` });
		const { error } = await db()
			.from('users')
			// only sent when ticked, so adding works before the column exists
			.update({ role: 'reviewer', review_pay: pay, ...(needsCheck ? { review_needs_check: true } : {}) })
			.eq('id', user.id);
		if (error) return fail(500, { reviewerMessage: error.message });
		await logAdminAction(admin.id, 'reviewer_added', user.id, `${email}, paid in ${pay}${needsCheck ? ', approvals checked' : ''}`);
		return { reviewerAdded: user.display_name ?? email };
	},

	/** Switch a reviewer between being paid in hours and in cash, from now on. */
	setReviewerPay: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = String(form.get('user_id') ?? '');
		if (!/^[0-9a-f-]{36}$/.test(id)) return fail(400, { reviewerMessage: 'Invalid reviewer.' });
		const pay = form.get('review_pay') === 'cash' ? 'cash' : 'hours';
		const { error } = await db().from('users').update({ review_pay: pay }).eq('id', id).eq('role', 'reviewer');
		if (error) return fail(500, { reviewerMessage: error.message });
		await logAdminAction(admin.id, 'reviewer_pay_set', id, pay);
		return { reviewerPaySet: true };
	},

	/** Whether an admin checks this reviewer's approvals before they go to Hack Club. */
	setReviewerCheck: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = String(form.get('user_id') ?? '');
		if (!/^[0-9a-f-]{36}$/.test(id)) return fail(400, { reviewerMessage: 'Invalid reviewer.' });
		const on = form.get('on') === 'yes';
		const { error } = await db().from('users').update({ review_needs_check: on }).eq('id', id).eq('role', 'reviewer');
		if (error) {
			// before migration 0049 the column isn't there yet
			return fail(500, { reviewerMessage: /review_needs_check/.test(error.message) ? 'Run migration 0049 on the database first, then try again.' : error.message });
		}
		await logAdminAction(admin.id, on ? 'reviewer_check_on' : 'reviewer_check_off', id, null);
		return { reviewerCheckSet: true };
	},

	/** A reviewer back to a participant. What they've earned stays theirs. */
	removeReviewer: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const id = String((await request.formData()).get('user_id') ?? '');
		if (!/^[0-9a-f-]{36}$/.test(id)) return fail(400, { reviewerMessage: 'Invalid reviewer.' });
		const { error } = await db().from('users').update({ role: 'participant' }).eq('id', id).eq('role', 'reviewer');
		if (error) return fail(500, { reviewerMessage: error.message });
		await logAdminAction(admin.id, 'reviewer_removed', id, null);
		return { reviewerRemoved: true };
	},

	/** Record that a cash-paid reviewer has been paid everything they're owed. */
	payReviewer: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = String(form.get('user_id') ?? '');
		if (!/^[0-9a-f-]{36}$/.test(id)) return fail(400, { message: 'Invalid reviewer.' });
		const n = await markReviewerPaid(id);
		await logAdminAction(admin.id, 'reviewer_paid_cash', id, `${n} review${n === 1 ? '' : 's'}`);
		return { paidReviews: n };
	},

	/** Work out nearest airports for anyone who's submitted and doesn't have one. */
	findAirports: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const result = await backfillOrigins({ all: form.get('all') === 'yes' });
		return { airports: result };
	},

	/**
	 * Freeze a participant's travel fund once their trip is being arranged —
	 * after that they can't move hours in or out of it themselves.
	 */
	travelLock: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		try {
			const userId = uuid(form.get('user_id')?.toString(), 'user');
			await setTravelLock(userId, form.get('locked') === 'yes');
			return { success: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	/** Ban a participant, with a reason. Unban clears the ban and leaves every other row alone. */
	ban: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		try {
			const userId = uuid(form.get('user_id')?.toString(), 'user');
			const reason = text(form.get('reason'), 'Reason', { max: 500, required: true });
			const result = await setParticipantBan(userId, true, reason, admin.id);
			if (!result.ok) return fail(result.status, { banMessage: result.message });
			await logAdminAction(admin.id, 'ban', userId, reason);
			return { banned: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { banMessage: e.message });
			throw e;
		}
	},

	unban: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		try {
			const userId = uuid(form.get('user_id')?.toString(), 'user');
			const result = await setParticipantBan(userId, false, null, admin.id);
			if (!result.ok) return fail(result.status, { banMessage: result.message });
			await logAdminAction(admin.id, 'unban', userId, null);
			return { unbanned: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { banMessage: e.message });
			throw e;
		}
	},

	/** Ban someone who isn't on the progress list, by the email they sign in with. */
	banByEmail: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		try {
			const email = String(form.get('email') ?? '').trim().toLowerCase();
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return fail(400, { banMessage: 'That doesn’t look like an email.' });
			const reason = text(form.get('reason'), 'Reason', { max: 500, required: true });
			const { data: found } = await db().from('users').select('id, role, display_name').ilike('email', email.replace(/[\\%_]/g, '\\$&'));
			const user = found?.[0];
			if (!user) return fail(404, { banMessage: `No account for ${email} yet.` });
			const result = await setParticipantBan(user.id, true, reason, admin.id);
			if (!result.ok) return fail(result.status, { banMessage: result.message });
			await logAdminAction(admin.id, 'ban', user.id, reason);
			return { bannedName: user.display_name ?? email };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { banMessage: e.message });
			throw e;
		}
	},

	/** Mark someone as not able to come (e.g. visa refused), or able again with no reason. */
	cantCome: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		try {
			const userId = uuid(form.get('user_id')?.toString(), 'user');
			const reason = text(form.get('reason'), 'Reason', { max: 200 });
			const { error } = await db().from('users').update({ cant_come: reason || null }).eq('id', userId);
			if (error) throw new Error(error.message);
			await logAdminAction(admin.id, reason ? 'cant_come' : 'can_come', userId, reason ?? '');
			return { success: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	/** Mark a claim as sent. No ledger effect — the debit happened at claim time. */
	fulfil: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		try {
			const claimId = uuid(form.get('claim_id')?.toString(), 'claim');
			await fulfilClaim(claimId, text(form.get('admin_notes'), 'Notes', { max: 500 }));
			return { success: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	/**
	 * Cancel a claim and refund it. The original debit is immutable, so this
	 * writes a compensating credit rather than deleting anything.
	 */
	cancel: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		try {
			const claimId = uuid(form.get('claim_id')?.toString(), 'claim');
			const result = await cancelClaim(
				claimId,
				admin.id,
				text(form.get('admin_notes'), 'Notes', { max: 500 })
			);
			if (!result.ok) return fail(409, { message: result.message });
			return { success: true };
		} catch (e) {
			if (e instanceof ValidationError) return fail(400, { message: e.message });
			throw e;
		}
	},

	/**
	 * A free-standing ledger entry outside the claim flow — a travel
	 * allocation, or a correction (either sign). The type decides the sign:
	 * reward_claimed/travel_allocation are always entered as a positive number
	 * of hours to take away and stored negative, matching the database's own
	 * sign-matches-type constraint, which is the real guard here — this only
	 * makes the form intuitive.
	 */
	grant: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();

		try {
			const userId = uuid(form.get('user_id')?.toString(), 'user');
			const type = oneOf(form.get('type'), GRANT_TYPES, 'Type');
			const rawAmount = signedHours(form.get('amount'), 'Amount');
			const note = text(form.get('note'), 'Note', { max: 500 });

			const amount = type === 'manual_adjustment' ? rawAmount : -Math.abs(rawAmount);

			await grantHours(userId, amount, type, note);
			return { success: true };
		} catch (e) {
			if (e instanceof ValidationError) {
				return fail(400, { message: e.message, field: e.field });
			}
			if (e instanceof Error && e.message.includes('hour_transactions_sign_matches_type')) {
				return fail(400, { message: 'That amount and type don’t match. Check the sign.' });
			}
			throw e;
		}
	}
};
