import { describe, expect, it } from 'vitest';
import {
	GALWAY_HOURS,
	galwayDecisionNotes,
	galwayJustification,
	galwayRecordId,
	galwayStartingHours,
	isGalwayRecord,
	isGalwayTeamMember,
	namedOnTeam,
	withGalwayJustification
} from './galway';

const shadow = { id: 'b7226136-59a6-4680-8a4a-67434caa2953', display_name: 'Anjali Dadlani' };
const amu = { id: '11111111-1111-1111-1111-111111111111', display_name: 'Amu' };

describe('galway hours', () => {
	it('starts at 5 hours, and keeps a saved amount', () => {
		expect(GALWAY_HOURS).toBe(5);
		expect(galwayStartingHours(null)).toBe(5);
		expect(galwayStartingHours(undefined)).toBe(5);
		expect(galwayStartingHours(0)).toBe(5);
		expect(galwayStartingHours(8)).toBe(8);
		expect(galwayStartingHours(2.5)).toBe(2.5);
		expect(galwayStartingHours(3.1)).toBe(3.1);
	});

	it('records the in-person allowance, and that AI was declared, without setting the hours', () => {
		expect(galwayJustification(false)).toBe(
			'Built in person at Expedition Galway. There is no Hackatime. The in-person allowance starts at 5 hours.'
		);
		expect(galwayJustification(true)).toBe(
			'Built in person at Expedition Galway. There is no Hackatime. The in-person allowance starts at 5 hours. AI use was declared.'
		);
		expect(galwayDecisionNotes(false, null)).toBe(galwayJustification(false));
		expect(galwayDecisionNotes(true, 'Looked at the demo.')).toBe(
			`${galwayJustification(true)}\n\nLooked at the demo.`
		);
	});

	it('keeps a justification the reviewer already started with the standard sentence', () => {
		const standard = galwayJustification(false);
		const edited = `${standard}\n\nDemo ran on their laptop.`;
		expect(withGalwayJustification({ 'Justification - Additional Justification': edited }, false)[
			'Justification - Additional Justification'
		]).toBe(edited);
		expect(withGalwayJustification({}, true)['Justification - Additional Justification']).toBe(galwayJustification(true));
	});
});

describe('galway team membership', () => {
	it('matches a name as words, not as a piece of another name', () => {
		expect(namedOnTeam('Shadow', 'Shadow, Eve Kennedy')).toBe(true);
		expect(namedOnTeam('Shadow', 'shadow')).toBe(true);
		expect(namedOnTeam('Amu', 'amu and cristian')).toBe(true);
		expect(namedOnTeam('Amu', 'Samuel and Amulya')).toBe(false);
		expect(namedOnTeam('Anjali Dadlani', 'built with Anjali Dadlani')).toBe(true);
		expect(namedOnTeam('Anjali', 'Anjali Dadlani')).toBe(true);
		expect(namedOnTeam('Al', '')).toBe(false);
	});

	it('blocks Shadow by display name or by the name Shadow', () => {
		expect(isGalwayTeamMember(shadow, 'Anjali Dadlani, Eve')).toBe(true);
		expect(isGalwayTeamMember(shadow, 'Shadow')).toBe(true);
		expect(isGalwayTeamMember(shadow, 'Eve Kennedy')).toBe(false);
		expect(isGalwayTeamMember(amu, 'Shadow')).toBe(false);
		expect(isGalwayTeamMember(amu, 'Amu')).toBe(true);
	});
});

describe('galway record ids', () => {
	it('never looks like an Airtable record', () => {
		const id = galwayRecordId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
		expect(id.startsWith('galway:')).toBe(true);
		expect(id.startsWith('rec')).toBe(false);
		expect(isGalwayRecord(id)).toBe(true);
		expect(isGalwayRecord('recABCDEFGHIJKLMN')).toBe(false);
	});
});
