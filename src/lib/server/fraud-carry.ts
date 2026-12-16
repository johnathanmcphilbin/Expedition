import { db } from './db';

/**
 * Fraud ticks and possible-fraud flags are stored per queue row
 * (`fraud_ticks` / `review_flags`, item_kind + item_key). A needs-changes
 * resubmit that updates the same `submission_queue` row keeps that key.
 * A resubmit that inserts a new row (the dashboard "Resubmit" link, which
 * opens a fresh form with `?project=` and no `resubmit_id`) does not.
 * The check belongs to the project, so a later row for the same person and
 * project still shows the earlier tick, and a new insert copies it on.
 */

export type MarkKind = 'hc' | 'new';

export type ProjectRow = {
	id: string;
	userId: string;
	names: string[];
	airtableRecordId: string | null;
};

export type MarkKey = { kind: MarkKind; key: string };

export function normaliseProjectName(name: string): string {
	return name.trim().toLowerCase();
}

/** Hackatime project names when we have them, otherwise the submission's own name. */
export function identityNames(row: {
	project_name?: string | null;
	hackatime_projects?: readonly string[] | null;
}): string[] {
	const listed = (row.hackatime_projects ?? []).map((name) => name.trim()).filter(Boolean);
	if (listed.length) return [...new Set(listed)];
	const name = row.project_name?.trim();
	return name ? [name] : [];
}

export function namesOverlap(left: readonly string[], right: readonly string[]): boolean {
	const wanted = new Set(left.map(normaliseProjectName).filter(Boolean));
	return right.some((name) => wanted.has(normaliseProjectName(name)));
}

/** Other queue rows for this person whose project names overlap. */
export function relatedRows(userId: string, names: readonly string[], rows: readonly ProjectRow[]): ProjectRow[] {
	if (!userId || !names.some((name) => name.trim())) return [];
	return rows.filter((row) => row.userId === userId && namesOverlap(names, row.names));
}

export function keysForRows(rows: readonly ProjectRow[]): MarkKey[] {
	const seen = new Set<string>();
	const keys: MarkKey[] = [];
	const add = (kind: MarkKind, key: string | null) => {
		if (!key) return;
		const id = `${kind}:${key}`;
		if (seen.has(id)) return;
		seen.add(id);
		keys.push({ kind, key });
	};
	for (const row of rows) {
		add('new', row.id);
		add('hc', row.airtableRecordId);
	}
	return keys;
}

export function pickLatest<T>(rows: readonly T[], at: (row: T) => string): T | null {
	let best: T | null = null;
	for (const row of rows) {
		if (!best || at(row) > at(best)) best = row;
	}
	return best;
}

/**
 * The tick or flag to show for this submission: its own key, and any earlier
 * row of the same project. The latest check wins, so who and when stay the
 * ones from that check.
 */
export function resolvedMark<T extends { at: string }>(
	ownKeys: readonly string[],
	userId: string | null,
	names: readonly string[],
	rows: readonly ProjectRow[],
	byKey: ReadonlyMap<string, T>
): T | null {
	const keys = new Set(ownKeys);
	if (userId) {
		for (const mark of keysForRows(relatedRows(userId, names, rows))) keys.add(`${mark.kind}:${mark.key}`);
	}
	return pickLatest(
		[...keys].flatMap((key) => {
			const mark = byKey.get(key);
			return mark ? [mark] : [];
		}),
		(mark) => mark.at
	);
}

/** What to write onto a new queue row so the original checker and time stay. */
export function copiedTick(
	targetId: string,
	source: { checked_by: string | null; checked_at: string }
): { item_kind: 'new'; item_key: string; checked_by: string | null; checked_at: string } {
	return {
		item_kind: 'new',
		item_key: targetId,
		checked_by: source.checked_by,
		checked_at: source.checked_at
	};
}

export function copiedFlag(
	targetId: string,
	source: { reason: string | null; flagged_by: string | null; flagged_at: string }
): { item_kind: 'new'; item_key: string; reason: string | null; flagged_by: string | null; flagged_at: string } {
	return {
		item_kind: 'new',
		item_key: targetId,
		reason: source.reason,
		flagged_by: source.flagged_by,
		flagged_at: source.flagged_at
	};
}

type QueueIdentity = {
	id: string;
	user_id: string;
	project_name: string | null;
	hackatime_projects: string[] | null;
	airtable_record_id: string | null;
};

function asProjectRow(row: QueueIdentity): ProjectRow {
	return {
		id: row.id,
		userId: row.user_id,
		names: identityNames(row),
		airtableRecordId: row.airtable_record_id
	};
}

async function queueRowsForUser(userId: string): Promise<ProjectRow[]> {
	const { data, error } = await db()
		.from('submission_queue')
		.select('id, user_id, project_name, hackatime_projects, airtable_record_id')
		.eq('user_id', userId);
	if (error) throw new Error(error.message);
	return ((data ?? []) as QueueIdentity[]).map(asProjectRow);
}

/** Every tick/flag key for this submission and the same person's overlapping projects. */
export async function projectMarkKeys(kind: MarkKind, key: string): Promise<MarkKey[]> {
	const own: MarkKey[] = [{ kind, key }];
	let userId: string | null = null;
	let names: string[] = [];
	if (kind === 'new') {
		const { data, error } = await db()
			.from('submission_queue')
			.select('id, user_id, project_name, hackatime_projects, airtable_record_id')
			.eq('id', key)
			.maybeSingle();
		if (error) throw new Error(error.message);
		if (!data) return own;
		const row = asProjectRow(data as QueueIdentity);
		userId = row.userId;
		names = row.names;
		if (row.airtableRecordId) own.push({ kind: 'hc', key: row.airtableRecordId });
	} else {
		const { data: linked, error } = await db()
			.from('submission_queue')
			.select('id, user_id, project_name, hackatime_projects, airtable_record_id')
			.eq('airtable_record_id', key);
		if (error) throw new Error(error.message);
		const rows = ((linked ?? []) as QueueIdentity[]).map(asProjectRow);
		if (rows.length) {
			userId = rows[0].userId;
			names = [...new Set(rows.flatMap((row) => row.names))];
		} else {
			const { data: sub, error: subError } = await db()
				.from('hackclub_submissions')
				.select('user_id, project_names_raw')
				.eq('airtable_record_id', key)
				.maybeSingle();
			if (subError) throw new Error(subError.message);
			userId = sub?.user_id ?? null;
			names = identityNames({ project_name: sub?.project_names_raw ?? null });
		}
	}
	if (!userId || !names.length) return dedupeKeys(own);
	const rows = await queueRowsForUser(userId);
	return dedupeKeys([...own, ...keysForRows(relatedRows(userId, names, rows))]);
}

function dedupeKeys(keys: MarkKey[]): MarkKey[] {
	const seen = new Set<string>();
	return keys.filter((key) => {
		const id = `${key.kind}:${key.key}`;
		if (seen.has(id)) return false;
		seen.add(id);
		return true;
	});
}

export async function deleteMarks(table: 'fraud_ticks' | 'review_flags', keys: readonly MarkKey[]): Promise<void> {
	for (const key of keys) {
		const { error } = await db().from(table).delete().eq('item_kind', key.kind).eq('item_key', key.key);
		if (error) throw new Error(error.message);
	}
}

/** Tick and untick history. Best-effort: a failed log never undoes the check. */
export async function recordFraudAction(action: 'fraud_tick' | 'fraud_untick' | 'fraud_tick_carry', actorId: string | null, target: string, note: string | null): Promise<void> {
	const { error } = await db().from('admin_actions').insert({ admin_id: actorId, action, target, note });
	if (error) console.error(action, error.message);
}

/**
 * A new queue row for a project that was already checked or flagged.
 * Copies the latest tick and the latest flag onto the new id, keeping who
 * and when. Does nothing when this row already has its own row (ignore
 * duplicates), and never fails the submission.
 */
export async function carryFraudOntoQueueRow(userId: string, targetId: string, names: readonly string[]): Promise<void> {
	try {
		const rows = await queueRowsForUser(userId);
		const sources = relatedRows(userId, names, rows).filter((row) => row.id !== targetId);
		const sourceKeys = keysForRows(sources);
		if (!sourceKeys.length) return;
		const itemKeys = [...new Set(sourceKeys.map((key) => key.key))];
		const [ticks, flags] = await Promise.all([
			db().from('fraud_ticks').select('item_kind, item_key, checked_by, checked_at').in('item_key', itemKeys),
			db().from('review_flags').select('item_kind, item_key, reason, flagged_by, flagged_at').in('item_key', itemKeys)
		]);
		if (ticks.error) throw new Error(ticks.error.message);
		if (flags.error) throw new Error(flags.error.message);
		const wanted = new Set(sourceKeys.map((key) => `${key.kind}:${key.key}`));
		const tick = pickLatest(
			(ticks.data ?? []).filter((row) => wanted.has(`${row.item_kind}:${row.item_key}`)),
			(row) => row.checked_at
		);
		if (tick) {
			const { data: inserted, error } = await db()
				.from('fraud_ticks')
				.upsert(copiedTick(targetId, tick), { onConflict: 'item_kind,item_key', ignoreDuplicates: true })
				.select('item_key');
			if (error) throw new Error(error.message);
			if (inserted?.length) {
				await recordFraudAction(
					'fraud_tick_carry',
					null,
					`new:${targetId}`,
					`from ${tick.item_kind}:${tick.item_key} checked_by ${tick.checked_by ?? 'unknown'} at ${tick.checked_at}`
				);
			}
		}
		const flag = pickLatest(
			(flags.data ?? []).filter((row) => wanted.has(`${row.item_kind}:${row.item_key}`)),
			(row) => row.flagged_at
		);
		if (flag) {
			const { error } = await db()
				.from('review_flags')
				.upsert(copiedFlag(targetId, flag), { onConflict: 'item_kind,item_key', ignoreDuplicates: true });
			if (error) throw new Error(error.message);
		}
	} catch (e) {
		console.error('carryFraudOntoQueueRow', e);
	}
}
