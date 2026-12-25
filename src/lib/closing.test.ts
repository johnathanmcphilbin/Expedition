import { describe, expect, it } from 'vitest';
import { CLOSES_AT, CLOSES_AT_MS, pad2, remainingUntil } from './closing';

describe('Expedition closing countdown', () => {
	it('targets midnight UTC entering 1 January 2027', () => {
		expect(CLOSES_AT).toBe('2027-01-01T00:00:00Z');
		expect(CLOSES_AT_MS).toBe(Date.UTC(2027, 0, 1, 0, 0, 0));
	});

	it('counts a week out from Christmas Day 2026', () => {
		const remaining = remainingUntil(Date.parse('2026-12-25T00:00:00Z'));
		expect(remaining.closed).toBe(false);
		expect(remaining.days).toBe(7);
		expect(remaining.hours).toBe(0);
		expect(remaining.minutes).toBe(0);
		expect(remaining.seconds).toBe(0);
	});

	it('splits leftover hours, minutes and seconds', () => {
		const remaining = remainingUntil(Date.parse('2026-12-31T22:58:57Z'));
		expect(remaining).toMatchObject({
			closed: false,
			days: 0,
			hours: 1,
			minutes: 1,
			seconds: 3
		});
	});

	it('closes at the target instant and stays closed after', () => {
		expect(remainingUntil(CLOSES_AT_MS).closed).toBe(true);
		expect(remainingUntil(CLOSES_AT_MS + 1)).toMatchObject({
			closed: true,
			days: 0,
			hours: 0,
			minutes: 0,
			seconds: 0,
			totalMs: 0
		});
	});

	it('pads unit values to two digits', () => {
		expect(pad2(0)).toBe('00');
		expect(pad2(7)).toBe('07');
		expect(pad2(12)).toBe('12');
	});
});
