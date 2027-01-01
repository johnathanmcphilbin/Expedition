import { env } from '$env/dynamic/private';
import {
	resolveIrelandSettings,
	splitLegalName,
	type IrelandSignupStatus
} from '$lib/ireland';
import { attendConfigFromEnv, inviteParticipant, type AttendInviteResult } from './attend';
import { db } from './db';

export type IrelandSettings = ReturnType<typeof resolveIrelandSettings>;

export type IrelandSignupRow = {
	id: string;
	name: string;
	email: string;
	age: number;
	school: string;
	county: string;
	github_username: string | null;
	built_note: string | null;
	built_url: string | null;
	status: IrelandSignupStatus;
	attend_participant_event_id: string | null;
	attend_synced_at: string | null;
	attend_error: string | null;
	decided_at: string | null;
	created_at: string;
};

export type IrelandCounts = {
	approved: number;
	pending: number;
	waitlist: number;
	rejected: number;
	holding: number;
};

type RpcResult = {
	ok?: boolean;
	error?: string;
	id?: string;
	status?: string;
	approved?: number;
	capacity?: number;
	promoted?: number;
};

function asRpc(data: unknown): RpcResult {
	if (typeof data === 'string') {
		try {
			return JSON.parse(data) as RpcResult;
		} catch {
			throw new Error('Unexpected database response');
		}
	}
	if (data && typeof data === 'object') return data as RpcResult;
	throw new Error('Unexpected database response');
}

export async function readIrelandSettings(): Promise<IrelandSettings> {
	const { data, error } = await db()
		.from('ireland_signup_settings')
		.select('signups_open, capacity')
		.eq('id', 1)
		.maybeSingle();
	if (error) throw new Error(error.message);
	return resolveIrelandSettings({
		envOpen: env.IRELAND_SIGNUPS_OPEN,
		envCapacity: env.IRELAND_CAPACITY,
		dbOpen: data?.signups_open ?? null,
		dbCapacity: data?.capacity ?? null
	});
}

export async function countSignups(): Promise<IrelandCounts> {
	const { data, error } = await db().from('ireland_signups').select('status');
	if (error) throw new Error(error.message);
	const counts: IrelandCounts = { approved: 0, pending: 0, waitlist: 0, rejected: 0, holding: 0 };
	for (const row of data ?? []) {
		const status = row.status as IrelandSignupStatus;
		if (status === 'approved') counts.approved++;
		else if (status === 'pending') counts.pending++;
		else if (status === 'waitlist') counts.waitlist++;
		else if (status === 'rejected') counts.rejected++;
	}
	counts.holding = counts.approved + counts.pending;
	return counts;
}

const SIGNUP_COLUMNS =
	'id, name, email, age, school, county, github_username, built_note, built_url, status, attend_participant_event_id, attend_synced_at, attend_error, decided_at, created_at';

export async function listSignups(): Promise<IrelandSignupRow[]> {
	const { data, error } = await db()
		.from('ireland_signups')
		.select(SIGNUP_COLUMNS)
		.order('created_at', { ascending: false });
	if (error) throw new Error(error.message);
	return (data ?? []) as IrelandSignupRow[];
}

export async function getSignup(id: string): Promise<IrelandSignupRow | null> {
	const { data, error } = await db().from('ireland_signups').select(SIGNUP_COLUMNS).eq('id', id).maybeSingle();
	if (error) throw new Error(error.message);
	return (data as IrelandSignupRow | null) ?? null;
}

export async function listNotifyEmails(): Promise<{ email: string; created_at: string }[]> {
	const { data, error } = await db()
		.from('ireland_notify_emails')
		.select('email, created_at')
		.order('created_at', { ascending: true });
	if (error) throw new Error(error.message);
	return data ?? [];
}

export async function saveIrelandSettings(args: { open: boolean; capacity: number }): Promise<IrelandSettings> {
	const capacity = Math.min(10000, Math.max(0, Math.trunc(args.capacity)));
	const { error } = await db()
		.from('ireland_signup_settings')
		.update({ signups_open: args.open, capacity })
		.eq('id', 1);
	if (error) throw new Error(error.message);
	const settings = await readIrelandSettings();
	await db().rpc('ireland_fill_waitlist', { p_capacity: settings.capacity });
	return settings;
}

export type StatusOutcome =
	| { ok: true; promoted: number }
	| { ok: false; error: 'missing' | 'capacity' | 'status'; approved?: number; capacity?: number };

export async function setSignupStatus(args: {
	id: string;
	status: 'approved' | 'rejected';
	override: boolean;
	adminId: string;
	capacity: number;
}): Promise<StatusOutcome> {
	const { data, error } = await db().rpc('ireland_set_status', {
		p_id: args.id,
		p_status: args.status,
		p_override: args.override,
		p_admin: args.adminId,
		p_capacity: args.capacity
	});
	if (error) throw new Error(error.message);
	const result = asRpc(data);
	if (result.ok) return { ok: true, promoted: result.promoted ?? 0 };
	if (result.error === 'capacity') {
		return { ok: false, error: 'capacity', approved: result.approved, capacity: result.capacity };
	}
	if (result.error === 'missing') return { ok: false, error: 'missing' };
	return { ok: false, error: 'status' };
}

export function attendConfig() {
	return attendConfigFromEnv({
		ATTEND_API_TOKEN: env.ATTEND_API_TOKEN,
		ATTEND_EVENT_ID: env.ATTEND_EVENT_ID,
		ATTEND_API_BASE: env.ATTEND_API_BASE
	});
}

async function markAttend(id: string, result: AttendInviteResult): Promise<void> {
	if (result.ok) {
		const { error } = await db()
			.from('ireland_signups')
			.update({
				attend_synced_at: new Date().toISOString(),
				attend_error: null,
				attend_participant_event_id: result.participantEventId
			})
			.eq('id', id);
		if (error) throw new Error(error.message);
		return;
	}
	const { error } = await db()
		.from('ireland_signups')
		.update({ attend_error: result.error, attend_synced_at: null })
		.eq('id', id);
	if (error) throw new Error(error.message);
}

/** Invite one approved person. No-op when Attend isn't configured. Does not change approval. */
export async function syncSignupToAttend(row: IrelandSignupRow): Promise<AttendInviteResult | null> {
	const config = attendConfig();
	if (!config) return null;
	if (row.status !== 'approved') return { ok: false, error: 'Only approved people are sent to Attend.' };
	const { firstName, lastName } = splitLegalName(row.name);
	const result = await inviteParticipant(config, {
		email: row.email,
		firstName,
		lastName,
		county: row.county
	});
	await markAttend(row.id, result);
	return result;
}
