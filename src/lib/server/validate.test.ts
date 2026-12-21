import { describe, expect, it } from 'vitest';
import { galwayApprovedHours, hours, ValidationError } from './validate';

describe('galway approved hours', () => {
	it('keeps any positive amount, including values that are not quarter hours', () => {
		expect(galwayApprovedHours('3.1', 'Approved hours')).toBe(3.1);
		expect(galwayApprovedHours('7.33', 'Approved hours')).toBe(7.33);
		expect(galwayApprovedHours('5', 'Approved hours')).toBe(5);
		expect(galwayApprovedHours('2.5', 'Approved hours')).toBe(2.5);
	});

	it('does not snap Galway hours the way ordinary review hours do', () => {
		expect(hours('3.1', 'Approved hours')).toBe(3);
		expect(galwayApprovedHours('3.1', 'Approved hours')).toBe(3.1);
	});

	it('rejects empty, zero, and amounts over 200', () => {
		expect(() => galwayApprovedHours('', 'Approved hours')).toThrow(ValidationError);
		expect(() => galwayApprovedHours('0', 'Approved hours')).toThrow(ValidationError);
		expect(() => galwayApprovedHours('0.001', 'Approved hours')).toThrow(ValidationError);
		expect(() => galwayApprovedHours('201', 'Approved hours')).toThrow(ValidationError);
	});
});
