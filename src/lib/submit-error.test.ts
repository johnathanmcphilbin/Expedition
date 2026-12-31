import { describe, expect, it } from 'vitest';
import { looksLikeParseError, readableSubmitFailure } from './submit-error';

describe('readable submit failures', () => {
	it('replaces the Firefox JSON.parse error with a retry message', () => {
		const message = readableSubmitFailure({
			type: 'error',
			error: new Error('JSON.parse: unexpected character at line 1 column 1 of the JSON data')
		});
		expect(message).toMatch(/Nothing was saved/);
		expect(message).not.toMatch(/JSON\.parse/);
	});

	it('explains an oversized upload', () => {
		expect(readableSubmitFailure({ status: 413, error: { message: 'Request Entity Too Large' } })).toMatch(
			/too large/
		);
	});

	it('keeps a real server error message', () => {
		expect(
			readableSubmitFailure({
				type: 'error',
				error: { message: 'Connect Hackatime first, then submit.' }
			})
		).toBe('Connect Hackatime first, then submit.');
	});

	it('recognises parse errors', () => {
		expect(looksLikeParseError('JSON.parse: unexpected character at line 1 column 1 of the JSON data')).toBe(
			true
		);
		expect(looksLikeParseError('Add a screenshot of your project')).toBe(false);
	});
});
