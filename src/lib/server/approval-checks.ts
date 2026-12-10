import { db } from './db';
import { canAdminCheck } from './guards';
import type { ApprovalCheckRow, UserRow } from './database.types';

/**
 * Approvals by a reviewer whose work an admin checks first (users.
 * review_needs_check). Nothing goes to Airtable and no hours are credited
 * until an admin says yes. See supabase/migrations/0049_reviewer_checks.sql.
 */

export type Kind = ApprovalCheckRow['item_kind'];
export type ApprovalCheck = ApprovalCheckRow;

/** Whether this reviewer's approvals wait for an admin. Admins' never do. */
export const needsCheck = (user: UserRow) => user.role !== 'admin' && !!user.review_needs_check;

const asCheck = (c: ApprovalCheck): ApprovalCheck => ({
	...c,
	approved_hours: Number(c.approved_hours),
	tracked_hours: c.tracked_hours === null ? null : Number(c.tracked_hours)
});

export async function listApprovalChecks(): Promise<ApprovalCheck[]> {
	const { data, error } = await db().from('approval_checks').select('*');
	// before the migration: nothing is waiting, and the queue still loads
	if (error) {
		console.error('listApprovalChecks', error.message);
		return [];
	}
	return ((data ?? []) as ApprovalCheck[]).map(asCheck);
}

export async function getApprovalCheck(kind: Kind, key: string): Promise<ApprovalCheck | null> {
	const { data, error } = await db().from('approval_checks').select('*').eq('item_kind', kind).eq('item_key', key).maybeSingle();
	if (error) throw new Error(error.message);
	return data ? asCheck(data as ApprovalCheck) : null;
}

/** Hold an approval for an admin. Approving it again replaces the last one. */
export async function holdForCheck(check: Omit<ApprovalCheck, 'held_at'>): Promise<void> {
	const { error } = await db()
		.from('approval_checks')
		.upsert({ ...check, held_at: new Date().toISOString() }, { onConflict: 'item_kind,item_key' });
	if (error) throw new Error(`Couldn't hold it for an admin's check: ${error.message}`);
}

export class ApprovalCheckError extends Error {
	status: 400 | 403 | 409 | 500;
	constructor(message: string, status: 400 | 403 | 409 | 500) {
		super(message);
		this.status = status;
	}
}

type Actor = { id: string; role: string; can_admin_check?: boolean | null };

function missingFunction(error: { code?: string; message: string }): boolean {
	return error.code === 'PGRST202' || /could not find the function/i.test(error.message);
}

/** Map a database refusal onto a message that contains no row contents. */
function rpcFailure(error: { code?: string; message: string }): ApprovalCheckError {
	const message = error.message ?? '';
	if (/own decision/i.test(message)) return new ApprovalCheckError("You can't check your own decision.", 403);
	if (/own project/i.test(message)) return new ApprovalCheckError("You can't check your own project.", 403);
	if (/referred/i.test(message)) return new ApprovalCheckError("You can't check someone you referred.", 403);
	if (error.code === '42501' || /not authorised/i.test(message)) return new ApprovalCheckError("You can't check this.", 403);
	if (error.code === 'P0002' || /already dealt with/i.test(message)) {
		return new ApprovalCheckError('Someone has already dealt with this one.', 409);
	}
	if (/hours/i.test(message)) return new ApprovalCheckError('Set how many hours to approve (more than zero).', 400);
	if (/feedback/i.test(message)) return new ApprovalCheckError('Write the feedback they will get.', 400);
	return new ApprovalCheckError("Couldn't update that check.", 500);
}

function asRpcCheck(data: unknown): ApprovalCheck | null {
	if (!data) return null;
	const row = typeof data === 'string' ? (JSON.parse(data) as ApprovalCheck) : (data as ApprovalCheck);
	return asCheck(row);
}

/**
 * Take a held approval off the list to act on it. Only one request gets it,
 * so pressing yes twice can't send it twice. The database re-reads
 * can_admin_check and refuses a checker's own decision.
 */
export async function takeApprovalCheck(actor: Actor, kind: Kind, key: string): Promise<ApprovalCheck | null> {
	const { data, error } = await db().rpc('take_approval_check', { p_actor: actor.id, p_kind: kind, p_key: key });
	if (error) {
		// Before migration 0052 an admin still releases holds the old way.
		if (missingFunction(error) && actor.role === 'admin') {
			const { data: rows, error: delError } = await db().from('approval_checks').delete().eq('item_kind', kind).eq('item_key', key).select('*');
			if (delError) throw new Error(delError.message);
			const c = (rows as ApprovalCheck[] | null)?.[0];
			return c ? asCheck(c) : null;
		}
		if (missingFunction(error)) throw new ApprovalCheckError('Run migration 0052 on the database first.', 500);
		throw rpcFailure(error);
	}
	return asRpcCheck(data);
}

/** Put one back after sending it failed, so it can be tried again. */
export async function restoreApprovalCheck(actor: Actor, check: ApprovalCheck): Promise<void> {
	const { error } = await db().rpc('restore_approval_check', {
		p_actor: actor.id,
		p_kind: check.item_kind,
		p_key: check.item_key,
		p_approved_by: check.approved_by,
		p_approved_hours: check.approved_hours,
		p_tracked_hours: check.tracked_hours,
		p_hackatime_project: check.hackatime_project,
		p_internal_notes: check.internal_notes,
		p_participant_feedback: check.participant_feedback,
		p_held_at: check.held_at
	});
	if (error) {
		if (missingFunction(error) && actor.role === 'admin') {
			const { error: upsertError } = await db().from('approval_checks').upsert(check, { onConflict: 'item_kind,item_key' });
			if (upsertError) console.error('restoreApprovalCheck', upsertError.message);
			return;
		}
		console.error('restoreApprovalCheck', error.code ?? 'error');
	}
}

/**
 * A held approval is read-only unless this person may run the admin check.
 * They can save field edits; approve / reject / send-back stay on the check
 * buttons, which send it as the original reviewer.
 * Returns the error to show, or null when the save may proceed.
 */
export function rejectHeldEdit(canCheck: boolean, held: boolean, savingFieldsOnly: boolean): string | null {
	if (!held) return null;
	if (canCheck && savingFieldsOnly) return null;
	return "This one's waiting on an admin's check.";
}

/** Field edits on a hold: checkers may edit someone else's; never their own. */
export function heldEditBlock(
	actor: Actor,
	held: { approved_by: string } | null,
	savingFieldsOnly: boolean
): string | null {
	if (!held) return null;
	if (actor.role !== 'admin' && held.approved_by === actor.id) return "You can't check your own decision.";
	return rejectHeldEdit(canAdminCheck(actor), true, savingFieldsOnly);
}

/**
 * Resend writes hours onto Hack Club's Airtable. A hold, or a review that
 * is not approved yet, must not get there: that is how an admin-checked
 * reviewer's hours would publish before anyone releases the check.
 */
export function airtableResendProblem(status: string | null | undefined, held: boolean): string | null {
	if (held) return "This one's waiting on an admin's check.";
	if (status !== 'approved') return "This review isn't approved, so its hours stay off Airtable.";
	return null;
}

/** Hours and feedback an admin's edit must keep valid, because clearing the check sends them. */
export function heldFieldProblem(approvedHours: number | null, feedback: string | null): string | null {
	if (approvedHours === null || approvedHours <= 0) return 'Set how many hours to approve (more than zero).';
	if (!feedback?.trim()) return 'Write the feedback they will get.';
	return null;
}

/**
 * Write a checker's edits onto the held approval. Who approved it, and when,
 * stay as they were — clearing the check still sends it as that reviewer.
 * The database re-checks the permission, including refusing their own decision.
 */
export async function updateHeldCheck(
	actor: Actor,
	kind: Kind,
	key: string,
	edits: {
		approved_hours: number;
		tracked_hours: number | null;
		hackatime_project?: string | null;
		internal_notes: string | null;
		participant_feedback: string;
	}
): Promise<void> {
	if (!(edits.approved_hours > 0)) throw new ApprovalCheckError('Set how many hours to approve (more than zero).', 400);
	const feedback = edits.participant_feedback.trim();
	if (!feedback) throw new ApprovalCheckError('Write the feedback they will get.', 400);
	const { error } = await db().rpc('update_held_approval_check', {
		p_actor: actor.id,
		p_kind: kind,
		p_key: key,
		p_approved_hours: edits.approved_hours,
		p_tracked_hours: edits.tracked_hours,
		p_hackatime_project: edits.hackatime_project ?? null,
		p_touch_project: edits.hackatime_project !== undefined,
		p_internal_notes: edits.internal_notes,
		p_participant_feedback: feedback
	});
	if (!error) return;
	if (missingFunction(error) && actor.role === 'admin') {
		const patch: Partial<ApprovalCheck> = {
			approved_hours: edits.approved_hours,
			tracked_hours: edits.tracked_hours,
			internal_notes: edits.internal_notes,
			participant_feedback: feedback
		};
		if (edits.hackatime_project !== undefined) patch.hackatime_project = edits.hackatime_project;
		const { data, error: updateError } = await db()
			.from('approval_checks')
			.update(patch)
			.eq('item_kind', kind)
			.eq('item_key', key)
			.select('item_key');
		if (updateError) throw new Error(updateError.message);
		if (!data?.length) throw new ApprovalCheckError('Someone has already dealt with this one.', 409);
		return;
	}
	if (missingFunction(error)) throw new ApprovalCheckError('Run migration 0052 on the database first.', 500);
	throw rpcFailure(error);
}
