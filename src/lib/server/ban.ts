import { error } from '@sveltejs/kit';
import { db } from './db';

/** Shown to a signed-in participant who has been banned. */
export const BANNED_MESSAGE = 'Your account has been banned from Expedition';

export type BanFields = {
	role?: string | null;
	banned_at?: string | null;
};

/**
 * A ban blocks the participant experience. Admins and reviewers keep their
 * own tools: a timestamp on their row does not lock them out.
 */
export function isBannedParticipant(user: BanFields | null | undefined): boolean {
	if (!user?.banned_at) return false;
	if (user.role === 'admin' || user.role === 'reviewer') return false;
	return true;
}

/** Throws the ban response. Form actions and loads call this with the session user. */
export function requireUnbanned(user: BanFields | null | undefined): void {
	if (isBannedParticipant(user)) error(403, BANNED_MESSAGE);
}

const STATIC_ASSET = /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|map|woff2?|txt|xml|webmanifest)$/i;

export function isStaticAsset(pathname: string): boolean {
	if (pathname.startsWith('/_app/') || pathname.startsWith('/@')) return true;
	if (pathname.includes('__data.json')) return false;
	return STATIC_ASSET.test(pathname);
}

/** allow: handle the request. redirect: send them to the ban page. block: refuse the write. */
export type BanDecision = 'allow' | 'redirect' | 'block';

/**
 * What to do with one request. A banned participant may open the ban page,
 * sign out, and load static assets. Every other read goes to the ban page.
 * Every other write is refused, so hiding a button is not the only check.
 */
export function bannedParticipantDecision(user: BanFields | null | undefined, pathname: string, method: string): BanDecision {
	if (!isBannedParticipant(user)) return 'allow';
	const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
	const read = method === 'GET' || method === 'HEAD';
	if (isStaticAsset(path) && read) return 'allow';
	if (path === '/banned' || path === '/banned/__data.json') return read ? 'allow' : 'block';
	if (path === '/auth/logout' && method === 'POST') return 'allow';
	if (path.endsWith('/__data.json')) return 'block';
	if (read) return 'redirect';
	return 'block';
}

export type BanPatch = {
	banned_at: string | null;
	banned_reason: string | null;
	banned_by: string | null;
};

/**
 * The only columns a ban or unban writes. Unban clears all three, so the
 * ban is fully reversible. No other user data is touched.
 */
export function banPatch(input: {
	ban: boolean;
	reason: string | null;
	adminId: string;
	targetRole: string;
	now: string;
}): { ok: true; patch: BanPatch } | { ok: false; message: string } {
	if (!input.ban) {
		return { ok: true, patch: { banned_at: null, banned_reason: null, banned_by: null } };
	}
	if (input.targetRole === 'admin') return { ok: false, message: 'Admins can’t be banned.' };
	if (input.targetRole === 'reviewer') return { ok: false, message: 'Reviewers can’t be banned. Remove them as a reviewer first.' };
	const reason = input.reason?.trim() ?? '';
	if (!reason) return { ok: false, message: 'A reason is required.' };
	if (reason.length > 500) return { ok: false, message: 'Reason must be under 500 characters.' };
	return {
		ok: true,
		patch: { banned_at: input.now, banned_reason: reason, banned_by: input.adminId }
	};
}

/** Null when this person may act, or when the ban columns are not there yet. */
export async function participantBanMessage(userId: string): Promise<string | null> {
	const { data, error: readError } = await db().from('users').select('role, banned_at').eq('id', userId).maybeSingle();
	if (readError || !data) return null;
	return isBannedParticipant(data) ? BANNED_MESSAGE : null;
}

/** Refuses the write before any row is inserted. No-op until migration 0050 exists. */
export async function assertNotBanned(userId: string): Promise<void> {
	if (await participantBanMessage(userId)) throw new BannedError();
}

export class BannedError extends Error {
	constructor() {
		super(BANNED_MESSAGE);
		this.name = 'BannedError';
	}
}

/** Banned participants. Empty if the columns are not there yet, so lists still load. */
export async function bannedParticipantIds(): Promise<Set<string>> {
	const { data, error: readError } = await db().from('users').select('id, role, banned_at').not('banned_at', 'is', null);
	if (readError) {
		if (!/banned_at/.test(readError.message)) console.error('bannedParticipantIds', readError.message);
		return new Set();
	}
	return new Set((data ?? []).filter((u) => isBannedParticipant(u)).map((u) => u.id));
}

/**
 * Ban or unban one person. Only the three ban columns are written. Banning
 * is limited to participants; unban clears the columns for whoever they are.
 */
export async function setParticipantBan(
	userId: string,
	ban: boolean,
	reason: string | null,
	adminId: string
): Promise<{ ok: true; patch: BanPatch } | { ok: false; status: number; message: string }> {
	const { data: target, error: readError } = await db().from('users').select('id, role').eq('id', userId).maybeSingle();
	if (readError) return { ok: false, status: 500, message: readError.message };
	if (!target) return { ok: false, status: 404, message: 'No such person.' };
	const decision = banPatch({
		ban,
		reason,
		adminId,
		targetRole: target.role,
		now: new Date().toISOString()
	});
	if (!decision.ok) return { ok: false, status: 400, message: decision.message };

	let update = db().from('users').update(decision.patch).eq('id', userId);
	if (ban) update = update.eq('role', 'participant');
	const { data, error: writeError } = await update.select('id');
	if (writeError) {
		if (/banned_at|banned_reason|banned_by/.test(writeError.message)) {
			return { ok: false, status: 500, message: 'Run migration 0050 on the database first, then try again.' };
		}
		return { ok: false, status: 500, message: writeError.message };
	}
	if (ban && !data?.length) return { ok: false, status: 400, message: 'Only a participant can be banned.' };
	return { ok: true, patch: decision.patch };
}
