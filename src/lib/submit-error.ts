/**
 * Turn a failed SvelteKit form result into a sentence a participant can act on.
 * `use:enhance` JSON-parses the POST body; when that body is HTML or plain
 * text, Firefox surfaces `JSON.parse: unexpected character...` and the page
 * is replaced by that exception. Callers should show this string on the form
 * instead of handing the raw parse error to the error page.
 */
export function readableSubmitFailure(result: {
	type?: string;
	status?: number;
	error?: unknown;
}): string {
	const status = result.status;
	const message = errorMessage(result.error);

	if (status === 413 || /entity too large|payload too large|body size/i.test(message)) {
		return 'That screenshot is too large to upload. Try a smaller PNG or JPEG, then submit again.';
	}
	if (status === 401 || status === 403) {
		if (/banned/i.test(message)) return message;
		return 'Your sign-in expired. Refresh the page, sign in again, and resubmit. Nothing was saved.';
	}
	if (
		!result.type ||
		/JSON\.parse|unexpected character|Unexpected token|not valid JSON|unexpected end of/i.test(message)
	) {
		return 'Something went wrong sending your submission. Nothing was saved, so you can try again. If the screenshot is large, use a smaller PNG or JPEG.';
	}
	if (message && !looksLikeParseError(message)) return message;
	return 'Something went wrong sending your submission. Nothing was saved, so you can try again.';
}

export function looksLikeParseError(message: string): boolean {
	return /JSON\.parse|unexpected character|Unexpected token|not valid JSON|unexpected end of/i.test(message);
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === 'string') return error;
	if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
		return error.message;
	}
	return '';
}
