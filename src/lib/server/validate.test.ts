import { describe, expect, it } from 'vitest';
import { galwayApprovedHours, grantHours, hours, normalizeScreenshot, sniffImageType, ValidationError } from './validate';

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

	it('rejects amounts that round down to zero', () => {
		expect(() => hours('0.1', 'Approved hours')).toThrow(ValidationError);
	});

	it('rejects empty, zero, and amounts over 200', () => {
		expect(() => galwayApprovedHours('', 'Approved hours')).toThrow(ValidationError);
		expect(() => galwayApprovedHours('0', 'Approved hours')).toThrow(ValidationError);
		expect(() => galwayApprovedHours('0.001', 'Approved hours')).toThrow(ValidationError);
		expect(() => galwayApprovedHours('201', 'Approved hours')).toThrow(ValidationError);
	});
});

describe('grant hours', () => {
	it('accepts quarter hours, including 4.5', () => {
		expect(grantHours('4.5', 'Hours')).toBe(4.5);
		expect(grantHours('0.25', 'Hours')).toBe(0.25);
		expect(grantHours('1', 'Hours')).toBe(1);
		expect(grantHours('4.50', 'Hours')).toBe(4.5);
	});

	it('snaps to the same quarter-hour precision as approved hours', () => {
		expect(grantHours('4.6', 'Hours')).toBe(4.5);
		expect(grantHours('4.4', 'Hours')).toBe(4.5);
		expect(hours('4.6', 'Approved hours')).toBe(4.5);
	});

	it('rejects empty, zero, negative, NaN, and amounts that round below a quarter hour', () => {
		expect(() => grantHours('', 'Hours')).toThrow(ValidationError);
		expect(() => grantHours('0', 'Hours')).toThrow(ValidationError);
		expect(() => grantHours('-1', 'Hours')).toThrow(ValidationError);
		expect(() => grantHours('nope', 'Hours')).toThrow(ValidationError);
		expect(() => grantHours('Infinity', 'Hours')).toThrow(ValidationError);
		expect(() => grantHours('0.1', 'Hours')).toThrow(ValidationError);
		expect(() => grantHours('201', 'Hours')).toThrow(ValidationError);
	});
});

describe('screenshot type', () => {
	const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

	it('recognises a PNG from its magic bytes', () => {
		expect(sniffImageType(png)).toBe('image/png');
		expect(sniffImageType(Uint8Array.from([0, 1, 2, 3]))).toBeNull();
	});

	it('accepts a PNG whose browser type is blank', async () => {
		const file = new File([png], 'shot.png', { type: '' });
		const normalized = await normalizeScreenshot(file);
		expect(normalized?.type).toBe('image/png');
	});

	it('rejects bytes that are not a supported image', async () => {
		const file = new File([Uint8Array.from([1, 2, 3, 4])], 'shot.bin', { type: '' });
		expect(await normalizeScreenshot(file)).toBeNull();
	});
});
