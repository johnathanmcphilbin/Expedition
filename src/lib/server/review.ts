import { db } from './db';
import type { SubmissionStatus } from './database.types';

/**
 * Submit a review decision.
 *
 * All of the dangerous logic lives in the `review_hackclub_submission`
 * Postgres function (see supabase/migrations/0004_hackclub_submissions.sql,
 * replaced in 0023 and 0051): permission check, self-review check,
 * terminal-state check, the review write and the ledger credit all happen
 * in ONE transaction.
 *
 * Approved and rejected stay terminal here. An organiser pulls an approval
 * back with `reverseApprovedReview` (migration 0051), which is a separate
 * confirm step — this function does not silently rewrite one.
 *
 * `reviewerId` comes from the server session. The client cannot influence who
 * the reviewer is, nor what role they hold — the function re-reads the role
 * from the database itself.
 */

export type ReviewOutcome = { ok: true; reviewId: string } | { ok: false; message: string };

export async function submitReview(params: {
	reviewId: string;
	reviewerId: string;
	status: SubmissionStatus;
	approvedHours: number | null;
	internalNotes: string | null;
	participantFeedback: string | null;
	submittedHours: number | null;
}): Promise<ReviewOutcome> {
	const { data, error } = await db().rpc('review_hackclub_submission', {
		p_review_id: params.reviewId,
		p_reviewer_id: params.reviewerId,
		p_status: params.status,
		p_approved_hours: params.approvedHours,
		p_internal_notes: params.internalNotes,
		p_participant_feedback: params.participantFeedback,
		p_submitted_hours: params.submittedHours
	});

	if (error) {
		// A retry or double-click races into the unique indexes
		// (submission_reviews_one_per_project / hour_transactions_one_credit_per_submission).
		if (error.code === '23505' || /already/i.test(error.message)) {
			return { ok: false, message: 'This review has already been decided.' };
		}
		if (error.code === '42501') {
			return { ok: false, message: error.message };
		}
		return { ok: false, message: 'Could not record that review. Try again.' };
	}

	return { ok: true, reviewId: data as unknown as string };
}

/** The reverse form has to send this exact value. Anything else is not a confirm. */
export function reversalConfirmProblem(confirm: string | File | null): string | null {
	if (confirm !== 'yes') return 'Tick the confirmation before reversing an approval.';
	return null;
}

/**
 * Take an approved review back to pending. Admin only, enforced again in
 * Postgres. The original credit stays; a negative manual_adjustment removes
 * it from the balance. Returns how many hours came off.
 */
export async function reverseApprovedReview(
	reviewId: string,
	adminId: string,
	reason: string
): Promise<{ ok: true; hoursRemoved: number } | { ok: false; message: string }> {
	const { data, error } = await db().rpc('reverse_approved_review', {
		p_review_id: reviewId,
		p_admin_id: adminId,
		p_reason: reason
	});
	if (error) {
		if (error.code === 'PGRST202' || /could not find the function/i.test(error.message)) {
			return { ok: false, message: 'Reversing approvals is not available until the database update is applied.' };
		}
		if (error.code === '42501') return { ok: false, message: 'Only an organiser can reverse an approval.' };
		if (/only an approved/i.test(error.message)) return { ok: false, message: 'Only an approved review can be reversed.' };
		if (error.code === '22023' || /reason/i.test(error.message)) {
			return {
				ok: false,
				message: /too long/i.test(error.message) ? 'That reason is too long.' : 'A reason is required.'
			};
		}
		if (error.code === 'P0002') return { ok: false, message: 'Review not found.' };
		console.error('reverse_approved_review', error.message);
		return { ok: false, message: "Couldn't reverse that review. Try again." };
	}
	return { ok: true, hoursRemoved: Number(data) };
}

/**
 * Hours to write into Airtable for this decision. A review that was approved
 * and then reversed must not put those hours back on a rejection, a draft
 * save, or a request for changes. A fresh pending review is left alone, and
 * a new approval writes the hours being approved.
 */
export async function airtableHoursAfterDecision(
	reviewId: string,
	status: SubmissionStatus,
	approvedHours: number | null,
	storedHours: number | null
): Promise<number | null> {
	const chosen = approvedHours ?? storedHours;
	if (status === 'approved') return chosen;
	const { data, error } = await db()
		.from('admin_actions')
		.select('id')
		.eq('action', 'reverse_approved_review')
		.eq('target', reviewId)
		.limit(1);
	if (error) {
		console.error('airtableHoursAfterDecision', error.message);
		return chosen;
	}
	if (data?.length) return 0;
	return chosen;
}
