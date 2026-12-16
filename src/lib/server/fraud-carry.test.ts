import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	copiedFlag,
	copiedTick,
	identityNames,
	keysForRows,
	relatedRows,
	resolvedMark,
	type ProjectRow
} from './fraud-carry';

const oldRow: ProjectRow = {
	id: 'e43af428-0000-4000-8000-000000000001',
	userId: 'manvith',
	names: ['the-last-three'],
	airtableRecordId: null
};
const newRow: ProjectRow = {
	id: '160394c4-0000-4000-8000-000000000002',
	userId: 'manvith',
	names: ['the-last-three'],
	airtableRecordId: null
};

describe('fraud check follows the project', () => {
	it('names a submission by its Hackatime projects, or by its own name', () => {
		expect(identityNames({ project_name: 'Lamp', hackatime_projects: ['Lamp', 'Shade'] })).toEqual(['Lamp', 'Shade']);
		expect(identityNames({ project_name: 'the-last-three', hackatime_projects: [] })).toEqual(['the-last-three']);
		expect(identityNames({ project_name: '  ', hackatime_projects: null })).toEqual([]);
	});

	it('shows the previous row’s tick when a resubmit inserted a new queue row', () => {
		const ticks = new Map([[`new:${oldRow.id}`, { by: 'Rahmat', at: '2026-12-10T12:00:00.000Z' }]]);
		expect(resolvedMark([`new:${newRow.id}`], newRow.userId, newRow.names, [oldRow, newRow], ticks)).toEqual({
			by: 'Rahmat',
			at: '2026-12-10T12:00:00.000Z'
		});
	});

	it('keeps a tick that is already on this row, and prefers the later check', () => {
		const ticks = new Map([
			[`new:${oldRow.id}`, { by: 'Rahmat', at: '2026-12-10T12:00:00.000Z' }],
			[`new:${newRow.id}`, { by: 'Kawtar', at: '2026-12-14T12:00:00.000Z' }]
		]);
		expect(resolvedMark([`new:${newRow.id}`], newRow.userId, newRow.names, [oldRow, newRow], ticks)?.by).toBe('Kawtar');
	});

	it('does not take a tick from a different project or a different person', () => {
		const otherProject: ProjectRow = { ...oldRow, id: 'other-project', names: ['something-else'] };
		const otherPerson: ProjectRow = { ...oldRow, id: 'other-person', userId: 'someone-else' };
		const ticks = new Map([
			['new:other-project', { by: 'A', at: '2026-12-10T00:00:00.000Z' }],
			['new:other-person', { by: 'B', at: '2026-12-11T00:00:00.000Z' }]
		]);
		expect(resolvedMark([`new:${newRow.id}`], newRow.userId, ['the-last-three'], [otherProject, otherPerson, newRow], ticks)).toBeNull();
	});

	it('matches project names ignoring case, including a tick stored on the Airtable id', () => {
		const sent: ProjectRow = {
			id: 'sent-row',
			userId: 'manvith',
			names: ['The-Last-Three'],
			airtableRecordId: 'recTHELASTTHREE'
		};
		const ticks = new Map([['hc:recTHELASTTHREE', { by: 'Amrit', at: '2026-12-09T00:00:00.000Z' }]]);
		expect(resolvedMark([`new:${newRow.id}`], 'manvith', ['the-last-three'], [sent, newRow], ticks)?.by).toBe('Amrit');
		expect(keysForRows(relatedRows('manvith', ['the-last-three'], [sent, newRow]))).toEqual([
			{ kind: 'new', key: 'sent-row' },
			{ kind: 'hc', key: 'recTHELASTTHREE' },
			{ kind: 'new', key: newRow.id }
		]);
	});

	it('copies the original checker and time onto the new row', () => {
		expect(
			copiedTick(newRow.id, {
				checked_by: 'reviewer-1',
				checked_at: '2026-12-10T12:00:00.000Z'
			})
		).toEqual({
			item_kind: 'new',
			item_key: newRow.id,
			checked_by: 'reviewer-1',
			checked_at: '2026-12-10T12:00:00.000Z'
		});
		expect(
			copiedFlag(newRow.id, {
				reason: 'hours don’t match commits',
				flagged_by: 'reviewer-1',
				flagged_at: '2026-12-10T12:00:00.000Z'
			}).flagged_at
		).toBe('2026-12-10T12:00:00.000Z');
	});

	it('copies on a new queue insert and leaves an in-place resubmit alone', () => {
		const queue = readFileSync(new URL('./queue.ts', import.meta.url), 'utf8');
		const insert = queue.slice(queue.indexOf('export async function queueSubmission'), queue.indexOf('export async function listOwnQueued'));
		expect(insert).toContain('carryFraudOntoQueueRow');
		const resubmit = queue.slice(queue.indexOf('export async function resubmitQueued'));
		expect(resubmit).not.toContain('fraud_ticks');
		const submit = readFileSync(new URL('../../routes/submit-to-hackclub/+page.server.ts', import.meta.url), 'utf8');
		expect(submit).toContain("filter((q) => q.status === 'pending')");
		expect(submit).toContain('resubmitQueued');
		expect(submit).toContain('queueSubmission');
	});

	it('shows a possible-fraud flag from the previous row of the same project', () => {
		const flags = new Map([[`new:${oldRow.id}`, { reason: 'copied repo', at: '2026-12-08T00:00:00.000Z' }]]);
		expect(resolvedMark([`new:${newRow.id}`], newRow.userId, newRow.names, [oldRow, newRow], flags)).toEqual({
			reason: 'copied repo',
			at: '2026-12-08T00:00:00.000Z'
		});
	});
});
