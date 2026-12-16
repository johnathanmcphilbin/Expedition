/**
 * Hours a reship should put in the review queue.
 *
 * An approved ship stores the Hackatime total at that moment
 * (`submittedHours`), not the slice that was credited. Tracked time only
 * grows, so that snapshot already includes every earlier ship of the same
 * projects. A later ship of an approved project covers only the time logged
 * since the latest snapshot. When a snapshot was never stored, the hours
 * actually credited stand in for it so the same credit cannot be queued twice.
 */

export type ApprovedShip = {
	projects: string[];
	/** Hackatime total for `projects` when this ship was approved. Cumulative. */
	submittedHours: number | null;
	/** Hours credited for this ship. */
	approvedHours: number;
	recordId?: string | null;
};

/** Prior-approval rows (from `listPriorApprovals`) as the shape the hour math uses. */
export function shipsFromPriorApprovals(
	rows: { recordId: string; projects: string[]; hours: number; submittedHours: number | null }[]
): ApprovedShip[] {
	return rows.map((r) => ({
		recordId: r.recordId,
		projects: r.projects,
		submittedHours: r.submittedHours,
		approvedHours: r.hours
	}));
}

export function roundHours(n: number): number {
	return Math.round(n * 100) / 100;
}

function namesOf(ship: ApprovedShip): string[] {
	return [...new Set(ship.projects.map((p) => p.toLowerCase().trim()).filter(Boolean))].sort();
}

/**
 * Hackatime hours on `projects` that an approved ship already covered.
 * Ships whose project list isn't entirely inside `projects` are left out:
 * their snapshot mixes in other work and can't be split. Pass
 * `excludeRecordId` to ignore the submission currently being reviewed.
 */
export function alreadyShippedHours(ships: ApprovedShip[], projects: string[], excludeRecordId?: string | null): number {
	const wanted = new Set(projects.map((p) => p.toLowerCase().trim()).filter(Boolean));
	if (!wanted.size) return 0;

	const grouped = new Map<string, ApprovedShip[]>();
	for (const ship of ships) {
		if (excludeRecordId && ship.recordId === excludeRecordId) continue;
		const names = namesOf(ship);
		if (!names.length || !names.every((n) => wanted.has(n))) continue;
		if (!(ship.approvedHours > 0) && !(ship.submittedHours != null && ship.submittedHours > 0)) continue;
		const key = names.join('\0');
		const list = grouped.get(key) ?? [];
		list.push(ship);
		grouped.set(key, list);
	}

	const groups = [...grouped.values()].map((list) => {
		const snapshots = list.map((s) => s.submittedHours).filter((n): n is number => n != null && n > 0);
		const hours = snapshots.length ? Math.max(...snapshots) : list.reduce((sum, s) => sum + s.approvedHours, 0);
		return { projects: namesOf(list[0]), hours };
	});
	if (!groups.length) return 0;

	// A handful of project combinations. Pick the set of snapshots that don't
	// share a project and cover the most time already reviewed. The largest
	// snapshot wins when there are too many to combine exactly, which never
	// double-counts the same project.
	if (groups.length > 16) return roundHours(Math.max(...groups.map((g) => g.hours)));

	const best = (i: number, used: Set<string>): number => {
		if (i >= groups.length) return 0;
		const skip = best(i + 1, used);
		const group = groups[i];
		if (group.projects.some((p) => used.has(p))) return skip;
		for (const p of group.projects) used.add(p);
		const take = group.hours + best(i + 1, used);
		for (const p of group.projects) used.delete(p);
		return Math.max(skip, take);
	};

	return roundHours(best(0, new Set()));
}

/** Time logged on `projects` that no approved ship has covered yet. */
export function unshippedHours(currentTracked: number, ships: ApprovedShip[], projects: string[], excludeRecordId?: string | null): number {
	return roundHours(Math.max(0, currentTracked - alreadyShippedHours(ships, projects, excludeRecordId)));
}

/**
 * What a submission should record as its tracked hours. Null when Hackatime
 * couldn't be read. Otherwise the full total on a first ship, and only the
 * new time when these projects were approved before.
 */
export function hoursForSubmission(
	currentTracked: number | null,
	ships: ApprovedShip[],
	projects: string[],
	excludeRecordId?: string | null
): number | null {
	if (currentTracked === null) return null;
	return unshippedHours(currentTracked, ships, projects, excludeRecordId);
}

/** True when an earlier approved ship already touched one of these projects. */
export function overlapsApprovedShip(ships: ApprovedShip[], projects: string[], excludeRecordId?: string | null): boolean {
	const wanted = new Set(projects.map((p) => p.toLowerCase().trim()).filter(Boolean));
	if (!wanted.size) return false;
	return ships.some(
		(s) =>
			!(excludeRecordId && s.recordId === excludeRecordId) &&
			s.projects.some((p) => wanted.has(p.toLowerCase().trim())) &&
			(s.approvedHours > 0 || (s.submittedHours != null && s.submittedHours > 0))
	);
}
