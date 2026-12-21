import { error } from '@sveltejs/kit';
import { participantBanMessage } from './ban';
import { db } from './db';
import { CHALLENGE, POOL } from '$lib/data';
import type {
	MailingSignupRow,
	RewardClaimRow,
	HackClubSubmissionRow,
	SubmissionReviewRow,
	HourTransactionRow,
	HourBalanceRow,
	ExpeditionProgressRow,
	UserRow,
	HourTransactionType,
	TravelBucket,
	TravelBucketsRow
} from './database.types';

/**
 * Data access. Every function that reads or writes something owned by a
 * participant takes an explicit `userId` from the session and filters on it —
 * ownership is never inferred from a value the browser supplied.
 *
 * There is deliberately no "create a project" or "create a submission" here.
 * Hack Club's own Unified YSWS submission is the only submission; Expedition
 * only caches it (hackclub_submissions) and reviews it (submission_reviews).
 * See docs/backend.md.
 */

// ------------------------------------------------------------ mailing list -

/** Best-effort, idempotent — resubmitting the same address is a no-op. */
export async function saveMailingSignup(email: string): Promise<void> {
	const { error: e } = await db()
		.from('mailing_signups')
		.upsert({ email } satisfies Partial<MailingSignupRow>, { onConflict: 'email' });
	if (e) throw new Error(e.message);
}

// ------------------------------------------------------- hack club cache ---

/** This user's cached Hack Club submissions. Sync first if this might be stale. */
export async function listHackClubSubmissions(userId: string): Promise<HackClubSubmissionRow[]> {
	const { data, error: e } = await db()
		.from('hackclub_submissions')
		.select('*')
		.eq('user_id', userId)
		.order('airtable_created_at', { ascending: false });
	if (e) throw new Error(e.message);
	return (data ?? []) as HackClubSubmissionRow[];
}

/** Every cached submission, matched or not — for the admin queue. */
export async function listAllHackClubSubmissions(): Promise<
	(HackClubSubmissionRow & { owner: Pick<UserRow, 'display_name' | 'email'> | null })[]
> {
	const { data, error: e } = await db()
		.from('hackclub_submissions')
		.select('*, users(display_name, email)')
		.order('airtable_created_at', { ascending: false });
	if (e) throw new Error(e.message);
	return (
		(data ?? []) as unknown as (HackClubSubmissionRow & {
			users: Pick<UserRow, 'display_name' | 'email'> | null;
		})[]
	).map((r) => ({ ...r, owner: r.users }));
}

/** Throws 404 when the submission isn't in the local cache. */
export async function getHackClubSubmission(
	airtableRecordId: string
): Promise<HackClubSubmissionRow> {
	const { data } = await db()
		.from('hackclub_submissions')
		.select('*')
		.eq('airtable_record_id', airtableRecordId)
		.maybeSingle();
	if (!data) error(404, 'Submission not found');
	return data as HackClubSubmissionRow;
}

/**
 * For an admin manually linking a submission Hack Club's Hackatime-ID match
 * missed — e.g. the submitter never got that field filled in on Hack Club's
 * form. Matches by name or email, newest accounts first.
 */
export async function searchUsers(
	query: string
): Promise<Pick<UserRow, 'id' | 'display_name' | 'email' | 'hackclub_id'>[]> {
	// Admin-only and only ever matched against non-sensitive columns, but
	// `.or()` parses this as a raw filter expression — strip characters that
	// have meaning there (`,()%*`) so a stray one can't reshape the query.
	const q = query.trim().replace(/[,()%*]/g, '');
	if (!q) return [];
	const { data, error: e } = await db()
		.from('users')
		.select('id, display_name, email, hackclub_id')
		.or(`display_name.ilike.%${q}%,email.ilike.%${q}%,hackclub_id.ilike.%${q}%`)
		.order('created_at', { ascending: false })
		.limit(8);
	if (e) throw new Error(e.message);
	return data ?? [];
}

/** Manually attach a submission to an Expedition account — see `searchUsers`. */
export async function linkSubmissionToUser(airtableRecordId: string, userId: string): Promise<void> {
	const { data: connection } = await db()
		.from('hackatime_connections')
		.select('hackatime_user_id')
		.eq('user_id', userId)
		.maybeSingle();

	const { error: e } = await db()
		.from('hackclub_submissions')
		.update({
			user_id: userId,
			hackatime_user_id: (connection as { hackatime_user_id: string | null } | null)?.hackatime_user_id ?? null
		})
		.eq('airtable_record_id', airtableRecordId);
	if (e) throw new Error(e.message);
}

// ------------------------------------------------------------- stats ------

const BUILDERS_TTL_MS = 5 * 60_000;
let buildersCache: { n: number; at: number } | null = null;
let buildersInFlight: Promise<number> | null = null;

/**
 * People who've actually signed in with Hack Club Auth. Every real HCA id
 * starts with `ident!`; anything else (stress-test accounts) is left out.
 *
 * Every page load and every nav poll asks for this, so it's kept for five
 * minutes per server instance, and concurrent asks share one query. Past
 * that, a failed count serves the last number rather than hitting the
 * database again straight away.
 */
export async function countBuilders(): Promise<number> {
	if (buildersCache && Date.now() - buildersCache.at < BUILDERS_TTL_MS) return buildersCache.n;
	buildersInFlight ??= queryBuilders()
		.then((n) => {
			buildersCache = { n, at: Date.now() };
			return n;
		})
		.catch((e) => {
			if (!buildersCache) throw e;
			buildersCache = { ...buildersCache, at: Date.now() };
			return buildersCache.n;
		})
		.finally(() => {
			buildersInFlight = null;
		});
	return buildersInFlight;
}

async function queryBuilders(): Promise<number> {
	const filtered = await db()
		.from('users')
		.select('id', { count: 'exact', head: true })
		.like('hackclub_id', 'ident!%')
		.is('banned_at', null);
	if (!filtered.error) return filtered.count ?? 0;
	// before migration 0050 the column isn't there yet
	if (!/banned_at/.test(filtered.error.message)) throw new Error(filtered.error.message);
	const { count, error: e } = await db().from('users').select('id', { count: 'exact', head: true }).like('hackclub_id', 'ident!%');
	if (e) throw new Error(e.message);
	return count ?? 0;
}

// ------------------------------------------------- connected projects ------

/**
 * The Hackatime projects this participant picked as the ones they're working
 * on. Returns [] if the table isn't there yet, so a deploy that lands before
 * its migration shows an empty list instead of a broken dashboard.
 */
export async function listConnectedProjects(userId: string): Promise<string[]> {
	const { data, error: e } = await db()
		.from('expedition_projects')
		.select('hackatime_project')
		.eq('user_id', userId)
		.order('created_at', { ascending: true });
	if (e) {
		console.error('listConnectedProjects', e.message);
		return [];
	}
	return (data ?? []).map((r) => r.hackatime_project as string);
}

export async function connectProject(userId: string, name: string): Promise<void> {
	const { error: e } = await db()
		.from('expedition_projects')
		.upsert({ user_id: userId, hackatime_project: name }, { onConflict: 'user_id,hackatime_project' });
	if (e) throw new Error(e.message);
}

export async function disconnectProject(userId: string, name: string): Promise<void> {
	const { error: e } = await db()
		.from('expedition_projects')
		.delete()
		.eq('user_id', userId)
		.eq('hackatime_project', name);
	if (e) throw new Error(e.message);
}

// ------------------------------------------------------------- reviews -----

/** This user's review status across their submissions, for their dashboard. */
export async function listOwnReviews(userId: string): Promise<SubmissionReviewRow[]> {
	const { data, error: e } = await db()
		.from('submission_reviews')
		.select('*')
		.eq('user_id', userId)
		.order('updated_at', { ascending: false });
	if (e) throw new Error(e.message);
	// this goes to the participant's own pages: reviewer-only notes stay out
	return ((data ?? []) as SubmissionReviewRow[])
		.filter((r) => !r.airtable_record_id.startsWith('galway:'))
		.map((r) => ({ ...r, internal_notes: null, reviewer_id: null }));
}

export type QueueItem = SubmissionReviewRow & {
	submission: HackClubSubmissionRow | null;
	owner: Pick<UserRow, 'display_name' | 'email'> | null;
};

/** Every review, joined to its cached submission + owner — the review queue's data. */
export async function listAllReviewsWithSubmissions(): Promise<QueueItem[]> {
	const { data, error: e } = await db()
		.from('submission_reviews')
		.select('*, hackclub_submissions(*), users!user_id(display_name, email)')
		.order('created_at', { ascending: true });
	if (e) throw new Error(e.message);
	return (
		(data ?? []) as unknown as (SubmissionReviewRow & {
			hackclub_submissions: HackClubSubmissionRow | null;
			users: Pick<UserRow, 'display_name' | 'email'> | null;
		})[]
	).map((r) => ({ ...r, submission: r.hackclub_submissions, owner: r.users }));
}

export async function getReviewForAdmin(reviewId: string): Promise<QueueItem> {
	const { data } = await db()
		.from('submission_reviews')
		.select('*, hackclub_submissions(*), users!user_id(display_name, email)')
		.eq('id', reviewId)
		.maybeSingle();
	if (!data) error(404, 'Review not found');
	const row = data as unknown as SubmissionReviewRow & {
		hackclub_submissions: HackClubSubmissionRow | null;
		users: Pick<UserRow, 'display_name' | 'email'> | null;
	};
	return { ...row, submission: row.hackclub_submissions, owner: row.users };
}

/**
 * Find or create the review row for one (submission, project) pair. Creating
 * one does not decide anything — it starts 'pending' with no hours — so this
 * is safe to call just from opening a submission to look at it.
 */
export async function getOrCreateReview(
	airtableRecordId: string,
	userId: string,
	hackatimeProject: string,
	submittedHours: number | null,
	/** when one review covers several Hackatime projects */
	hackatimeProjects?: string[]
): Promise<SubmissionReviewRow> {
	const existing = await db()
		.from('submission_reviews')
		.select('*')
		.eq('airtable_record_id', airtableRecordId)
		.eq('hackatime_project', hackatimeProject)
		.maybeSingle();
	if (existing.data) return existing.data as SubmissionReviewRow;

	const { data, error: e } = await db()
		.from('submission_reviews')
		.insert({
			airtable_record_id: airtableRecordId,
			user_id: userId,
			hackatime_project: hackatimeProject,
			submitted_hours: submittedHours,
			...(hackatimeProjects && hackatimeProjects.length > 1 ? { hackatime_projects: hackatimeProjects } : {})
		})
		.select('*')
		.single();
	if (e) throw new Error(e.message);
	return data as SubmissionReviewRow;
}

/** Rejected -> back in the queue as pending. Approved reviews are reversed separately; this still refuses them. */
export async function reopenReview(reviewId: string, adminId: string): Promise<{ ok: true } | { ok: false; message: string }> {
	const { error: e } = await db().rpc('reopen_review', { p_review_id: reviewId, p_admin_id: adminId });
	if (e) {
		if (/only a rejected/i.test(e.message)) return { ok: false, message: 'Only a rejected review can be moved back.' };
		console.error('reopen_review', e.message);
		return { ok: false, message: "Couldn't move it back just now. Try again." };
	}
	return { ok: true };
}

export async function countPendingReviews(): Promise<number> {
	const { count } = await db()
		.from('submission_reviews')
		.select('id', { count: 'exact', head: true })
		.in('status', ['pending', 'in_review', 'changes_requested']);
	return count ?? 0;
}

// ------------------------------------------------------------------ hours ---

/** Balances are derived from the ledger view, never from a stored column. */
export async function getBalance(userId: string): Promise<HourBalanceRow> {
	const { data } = await db()
		.from('user_hour_balances')
		.select('*')
		.eq('user_id', userId)
		.maybeSingle();

	return (
		(data as HourBalanceRow | null) ?? {
			user_id: userId,
			hours_earned: 0,
			hours_spent: 0,
			hours_available: 0,
			hours_travel: 0,
			travel_locked_at: null
		}
	);
}

/** How far around the expedition this user is — approved hours only. */
export async function getProgress(userId: string): Promise<ExpeditionProgressRow> {
	const { data } = await db()
		.from('user_expedition_progress')
		.select('*')
		.eq('user_id', userId)
		.maybeSingle();

	return (
		(data as ExpeditionProgressRow | null) ?? {
			user_id: userId,
			hours_earned: 0,
			hours_target: 40,
			checkpoints_reached: 0,
			checkpoints_total: 8,
			percent_complete: 0,
			hours_remaining: 40,
			finished: false
		}
	);
}

export async function listTransactions(userId: string): Promise<HourTransactionRow[]> {
	const { data } = await db()
		.from('hour_transactions')
		.select('*')
		.eq('user_id', userId)
		.order('created_at', { ascending: false });
	return (data ?? []) as HourTransactionRow[];
}

// ------------------------------------------------------------- claims -----

/**
 * Spend approved hours on a reward. The affordability check, the claim row
 * and the ledger debit all happen inside `claim_reward()` in one
 * transaction — never checked here, where two concurrent requests could both
 * pass a balance check before either had written its debit.
 */
export type ClaimOutcome = { ok: true; claimId: string } | { ok: false; message: string };

export async function claimReward(params: {
	userId: string;
	rewardKey: string;
	rewardName: string;
	hoursCost: number;
	note: string | null;
}): Promise<ClaimOutcome> {
	const banned = await participantBanMessage(params.userId);
	if (banned) return { ok: false, message: banned };
	const { data, error: e } = await db().rpc('claim_reward', {
		p_user_id: params.userId,
		p_reward_key: params.rewardKey,
		p_reward_name: params.rewardName,
		p_hours_cost: params.hoursCost,
		p_note: params.note
	});

	if (e) {
		if (/not enough hours/i.test(e.message)) {
			return { ok: false, message: "You don't have enough approved hours for that yet." };
		}
		return { ok: false, message: 'Could not record that claim. Try again.' };
	}
	return { ok: true, claimId: data as unknown as string };
}

// ------------------------------------------------------------ challenge ----

/** The collective pot: hours everyone has put in, and how many of those are theirs. */
export async function poolStatus(userId: string) {
	const pool = POOL;
	if (!pool) return null;
	const { data, error: e } = await db().from('reward_claims').select('user_id, hours_cost').eq('reward_key', pool.key).neq('status', 'cancelled');
	if (e) throw new Error(e.message);
	const rows = data ?? [];
	const sum = (rs: typeof rows) => Math.round(rs.reduce((t, r) => t + Number(r.hours_cost), 0) * 100) / 100;
	return { ...pool, raised: sum(rows), mine: sum(rows.filter((r) => r.user_id === userId)), people: new Set(rows.map((r) => r.user_id)).size };
}

/** Spots taken, and (for a participant) hours spent since it started and whether they won. */
export async function challengeStatus(userId: string | null) {
	const ch = CHALLENGE;
	if (!ch) return null;
	const [{ count }, mine] = await Promise.all([
		db().from('reward_claims').select('id', { count: 'exact', head: true }).eq('reward_key', ch.key).neq('status', 'cancelled'),
		userId
			? db().from('reward_claims').select('reward_key, hours_cost, created_at').eq('user_id', userId).neq('status', 'cancelled').gte('created_at', ch.since)
			: Promise.resolve({ data: [] as { reward_key: string; hours_cost: number }[] })
	]);
	const rows = mine.data ?? [];
	return {
		...ch,
		taken: count ?? 0,
		spent: rows.filter((c) => c.reward_key !== ch.key).reduce((t, c) => t + Number(c.hours_cost), 0),
		won: rows.some((c) => c.reward_key === ch.key)
	};
}

/** After a purchase: give them the prize if they've now earned it and a spot is left. */
export async function awardChallenge(userId: string): Promise<boolean> {
	if (!CHALLENGE) return false;
	const { data, error: e } = await db().rpc('award_challenge', {
		p_user_id: userId,
		p_key: CHALLENGE.key,
		p_name: `Challenge prize: ${CHALLENGE.prize}`,
		p_spots: CHALLENGE.spots,
		p_spend: CHALLENGE.spend,
		p_since: CHALLENGE.since
	});
	if (e) {
		console.error('awardChallenge', e.message);
		return false;
	}
	return data === true;
}

// ---------------------------------------------------------- travel fund ----

/**
 * Positive `hours` banks them toward Dublin travel; negative moves them back
 * to the gear balance. Affordability and the organiser lock are enforced
 * inside move_travel_hours(), under a row lock, not here.
 */
export async function moveTravelHours(
	userId: string,
	hours: number,
	bucket: TravelBucket
): Promise<{ ok: true } | { ok: false; message: string }> {
	const banned = await participantBanMessage(userId);
	if (banned) return { ok: false, message: banned };
	const { error: e } = await db().rpc('move_travel_hours', {
		p_user_id: userId,
		p_hours: hours,
		p_bucket: bucket
	});
	if (e) {
		if (/locked/i.test(e.message)) {
			return { ok: false, message: 'Your travel fund is locked while your trip is being arranged.' };
		}
		if (/not enough hours/i.test(e.message)) {
			return { ok: false, message: "You don't have that many hours available to bank." };
		}
		if (/not enough banked/i.test(e.message)) {
			return { ok: false, message: "You don't have that many hours in that part of your travel fund." };
		}
		console.error('move_travel_hours', e.message);
		return { ok: false, message: "Couldn't move those hours just now. Try again." };
	}
	return { ok: true };
}

/** Hours banked in each travel bucket. Zeros if the view isn't there yet. */
export async function getTravelBuckets(userId: string): Promise<TravelBucketsRow> {
	const empty = { user_id: userId, visa: 0, accommodation: 0, flights: 0 };
	const { data, error: e } = await db()
		.from('user_travel_buckets')
		.select('*')
		.eq('user_id', userId)
		.maybeSingle();
	if (e) {
		console.error('getTravelBuckets', e.message);
		return empty;
	}
	return (data as TravelBucketsRow | null) ?? empty;
}

export async function listAllTravelBuckets(): Promise<TravelBucketsRow[]> {
	const { data, error: e } = await db().from('user_travel_buckets').select('*');
	if (e) {
		console.error('listAllTravelBuckets', e.message);
		return [];
	}
	return (data ?? []) as TravelBucketsRow[];
}

export async function setTravelLock(userId: string, locked: boolean): Promise<void> {
	const { error: e } = await db()
		.from('users')
		.update({ travel_locked_at: locked ? new Date().toISOString() : null })
		.eq('id', userId);
	if (e) throw new Error(e.message);
}

export async function listOwnClaims(userId: string): Promise<RewardClaimRow[]> {
	const { data, error: e } = await db()
		.from('reward_claims')
		.select('*')
		.eq('user_id', userId)
		.order('created_at', { ascending: false });
	if (e) throw new Error(e.message);
	// the participant's own view: organiser notes stay out
	return ((data ?? []) as RewardClaimRow[]).map((c) => ({ ...c, admin_notes: null }));
}

export type AdminClaim = RewardClaimRow & {
	owner: Pick<UserRow, 'display_name' | 'email'> | null;
};

export async function listAllClaims(): Promise<AdminClaim[]> {
	const { data, error: e } = await db()
		.from('reward_claims')
		.select('*, users(display_name, email, hackclub_id)')
		.order('created_at', { ascending: false });
	if (e) throw new Error(e.message);
	return (
		(data ?? []) as unknown as (RewardClaimRow & {
			users: Pick<UserRow, 'display_name' | 'email' | 'hackclub_id'> | null;
		})[]
	)
		// stress-test accounts (not real Hack Club sign-ins) never need posting
		.filter((c) => c.users?.hackclub_id?.startsWith('ident!'))
		.map(({ users, ...c }) => ({ ...c, owner: users ? { display_name: users.display_name, email: users.email } : null }));
}

export async function fulfilClaim(claimId: string, adminNotes: string | null): Promise<void> {
	const { error: e } = await db()
		.from('reward_claims')
		.update({
			status: 'fulfilled',
			fulfilled_at: new Date().toISOString(),
			admin_notes: adminNotes
		})
		.eq('id', claimId)
		// a cancelled (refunded) claim can't then be marked sent
		.eq('status', 'requested');
	if (e) throw new Error(e.message);
}

/** Cancelling refunds via a compensating credit — the debit itself is immutable. */
export async function cancelClaim(
	claimId: string,
	adminId: string,
	adminNotes: string | null
): Promise<{ ok: true } | { ok: false; message: string }> {
	const { error: e } = await db().rpc('cancel_reward_claim', {
		p_claim_id: claimId,
		p_admin_id: adminId,
		p_admin_notes: adminNotes
	});
	if (e) {
		if (/already cancelled/i.test(e.message)) {
			return { ok: false, message: 'That claim was already cancelled.' };
		}
		return { ok: false, message: 'Could not cancel that claim.' };
	}
	return { ok: true };
}

// ----------------------------------------------------------------- admin ---

export type AdminUser = UserRow & { balance: HourBalanceRow };

/** Every user with their derived balance, for granting hours from the roster. */
export async function listUsersWithBalances(): Promise<AdminUser[]> {
	const [{ data: users, error: ue }, { data: balances }] = await Promise.all([
		db().from('users').select('*').order('created_at', { ascending: false }),
		db().from('user_hour_balances').select('*')
	]);
	if (ue) throw new Error(ue.message);

	const byUser = new Map<string, HourBalanceRow>(
		((balances ?? []) as HourBalanceRow[]).map((b) => [b.user_id, b])
	);

	return ((users ?? []) as UserRow[]).map((u) => ({
		...u,
		balance: byUser.get(u.id) ?? {
			user_id: u.id,
			hours_earned: 0,
			hours_spent: 0,
			hours_available: 0,
			hours_travel: 0,
			travel_locked_at: null
		}
	}));
}

/**
 * A free-standing ledger entry, outside the review flow — a correction, or a
 * reward/travel deduction agreed some other way. `checkpoint_approved` is
 * deliberately not grantable here: that type stays exclusively tied to a
 * reviewed Hack Club submission via `review_hackclub_submission()`, so every
 * hour credited that way has a submission behind it in the audit trail.
 */
export async function grantHours(
	userId: string,
	amount: number,
	type: Exclude<HourTransactionType, 'checkpoint_approved'>,
	note: string | null
): Promise<void> {
	const { error: e } = await db()
		.from('hour_transactions')
		.insert({ user_id: userId, amount, type, note });
	if (e) throw new Error(e.message);
}

/**
 * Hours already approved for this person on any of these Hackatime
 * projects, so a reviewer doesn't approve the same tracked time twice when
 * a project comes back for another round.
 */
export async function listPriorApprovals(
	userId: string,
	projects: string[],
	excludeRecordId: string | null = null
): Promise<{ recordId: string; projects: string[]; hours: number; submittedHours: number | null; reviewedAt: string | null }[]> {
	const wanted = new Set(projects.map((p) => p.toLowerCase()));
	if (!wanted.size) return [];
	const { data, error: e } = await db()
		.from('submission_reviews')
		.select('airtable_record_id, hackatime_project, hackatime_projects, approved_hours, submitted_hours, reviewed_at')
		.eq('user_id', userId)
		.eq('status', 'approved');
	if (e) {
		console.error('listPriorApprovals', e.message);
		return [];
	}
	return (data ?? [])
		.filter((r) => r.airtable_record_id !== excludeRecordId)
		.map((r) => ({
			recordId: r.airtable_record_id,
			projects: r.hackatime_projects?.length ? r.hackatime_projects : [r.hackatime_project],
			hours: Number(r.approved_hours ?? 0),
			submittedHours: r.submitted_hours == null ? null : Number(r.submitted_hours),
			reviewedAt: r.reviewed_at
		}))
		.filter((r) => r.projects.some((p) => wanted.has(p.toLowerCase())));
}
