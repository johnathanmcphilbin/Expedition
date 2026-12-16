import { describe, expect, it } from 'vitest';
import { alreadyShippedHours, overlapsApprovedShip, unshippedHours, type ApprovedShip } from './ship-hours';

const ship = (projects: string[], submittedHours: number | null, approvedHours: number, recordId?: string): ApprovedShip => ({
	projects,
	submittedHours,
	approvedHours,
	recordId
});

describe('hours on a reship of an approved project', () => {
	it('leaves a first ship covering every tracked hour', () => {
		expect(unshippedHours(6.5, [], ['widget'])).toBe(6.5);
		expect(alreadyShippedHours([], ['widget'])).toBe(0);
	});

	it('covers only the time logged since the last approved snapshot', () => {
		const ships = [ship(['widget'], 10, 8)];
		expect(alreadyShippedHours(ships, ['widget'])).toBe(10);
		expect(unshippedHours(10.67, ships, ['widget'])).toBe(0.67);
	});

	it('does not add cumulative snapshots of the same project together', () => {
		const ships = [ship(['widget'], 10, 8), ship(['widget'], 14, 3)];
		expect(alreadyShippedHours(ships, ['widget'])).toBe(14);
		expect(unshippedHours(15.25, ships, ['widget'])).toBe(1.25);
	});

	it('falls back to credited hours when no snapshot was stored', () => {
		const ships = [ship(['widget'], null, 8), ship(['widget'], null, 3)];
		expect(alreadyShippedHours(ships, ['widget'])).toBe(11);
		expect(unshippedHours(12, ships, ['widget'])).toBe(1);
	});

	it('uses a later snapshot instead of adding credited hours on top of it', () => {
		const ships = [ship(['widget'], 14, 8), ship(['widget'], null, 3)];
		expect(alreadyShippedHours(ships, ['widget'])).toBe(14);
	});

	it('adds ships of different projects', () => {
		const ships = [ship(['widget'], 10, 8), ship(['site'], 4, 4)];
		expect(alreadyShippedHours(ships, ['widget', 'site'])).toBe(14);
		expect(unshippedHours(16, ships, ['widget', 'site'])).toBe(2);
	});

	it('keeps one combined snapshot instead of summing it with itself', () => {
		const ships = [ship(['widget', 'site'], 10, 8), ship(['widget', 'site'], 14, 3)];
		expect(alreadyShippedHours(ships, ['widget', 'site'])).toBe(14);
	});

	it('prefers separate project snapshots when together they outgrow an older combined ship', () => {
		const ships = [ship(['widget', 'site'], 14, 12), ship(['widget'], 12, 2), ship(['site'], 4, 4)];
		expect(alreadyShippedHours(ships, ['widget', 'site'])).toBe(16);
	});

	it('prefers a later combined snapshot that already includes both projects', () => {
		const ships = [ship(['widget'], 10, 8), ship(['widget', 'site'], 14, 12)];
		expect(alreadyShippedHours(ships, ['widget', 'site'])).toBe(14);
	});

	it('does not guess at a snapshot that mixes in a project not being shipped', () => {
		const ships = [ship(['widget', 'other'], 14, 12)];
		expect(alreadyShippedHours(ships, ['widget'])).toBe(0);
		expect(overlapsApprovedShip(ships, ['widget'])).toBe(true);
	});

	it('ignores the submission currently open and matches project names loosely', () => {
		const ships = [ship(['Widget'], 10, 8, 'recTHIS'), ship(['widget'], 6, 6, 'recOLD')];
		expect(alreadyShippedHours(ships, ['widget'], 'recTHIS')).toBe(6);
		expect(overlapsApprovedShip(ships, ['Widget'], 'recTHIS')).toBe(true);
		expect(overlapsApprovedShip(ships, ['widget'], 'recOLD')).toBe(true);
		expect(overlapsApprovedShip([ship(['widget'], 10, 8, 'recTHIS')], ['widget'], 'recTHIS')).toBe(false);
	});

	it('never returns negative hours when tracked time is behind the snapshot', () => {
		expect(unshippedHours(9, [ship(['widget'], 10, 8)], ['widget'])).toBe(0);
	});
});
