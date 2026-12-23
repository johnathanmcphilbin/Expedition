/**
 * Server-side input validation. Every one of these runs on the server; nothing
 * the browser sends is trusted, including values that a disabled form field or
 * client-side check would appear to constrain.
 */

export class ValidationError extends Error {
	constructor(
		message: string,
		public field?: string
	) {
		super(message);
		this.name = 'ValidationError';
	}
}

export function text(
	value: FormDataEntryValue | null,
	field: string,
	opts: { min?: number; max: number; required?: boolean }
): string | null {
	if (typeof value !== 'string') {
		if (opts.required) throw new ValidationError(`${field} is required`, field);
		return null;
	}
	const trimmed = value.trim();
	if (!trimmed) {
		if (opts.required) throw new ValidationError(`${field} is required`, field);
		return null;
	}
	if (opts.min && trimmed.length < opts.min) {
		throw new ValidationError(`${field} must be at least ${opts.min} characters`, field);
	}
	if (trimmed.length > opts.max) {
		throw new ValidationError(`${field} must be under ${opts.max} characters`, field);
	}
	return trimmed;
}

/**
 * Accept only http(s) URLs. This rejects `javascript:`, `data:`, `file:` and
 * friends, which would otherwise become stored XSS the moment the value is
 * rendered into an href.
 */
export function url(
	value: FormDataEntryValue | null,
	field: string,
	opts: { required?: boolean } = {}
): string | null {
	const raw = text(value, field, { max: 2000, required: opts.required });
	if (!raw) return null;

	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		throw new ValidationError(`${field} must be a valid URL`, field);
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new ValidationError(`${field} must start with http:// or https://`, field);
	}
	return parsed.toString();
}

export function hours(value: FormDataEntryValue | null, field: string): number {
	if (typeof value !== 'string' || !value.trim()) {
		throw new ValidationError(`${field} is required`, field);
	}
	const n = Number(value);
	if (!Number.isFinite(n)) throw new ValidationError(`${field} must be a number`, field);
	if (n <= 0) throw new ValidationError(`${field} must be greater than zero`, field);
	if (n > 200) throw new ValidationError(`${field} is implausibly large`, field);
	// quarter-hour precision, and never trust the client's rounding
	const rounded = Math.round(n * 4) / 4;
	if (rounded <= 0) throw new ValidationError(`${field} must be greater than zero`, field);
	return rounded;
}

/**
 * Hours a participant can spend on a variable grant. Same quarter-hour
 * precision as approved hours and travel banking, so leftover fractions
 * such as 4.5h can be claimed in full.
 */
export function grantHours(value: FormDataEntryValue | null, field: string): number {
	const n = hours(value, field);
	if (n < 0.25) throw new ValidationError(`${field} must be at least 0.25`, field);
	return n;
}

/**
 * Galway hours are whatever positive amount the reviewer typed.
 * Hundredths match numeric(6, 2); they are not snapped to quarter hours.
 */
export function galwayApprovedHours(value: FormDataEntryValue | null, field: string): number {
	if (typeof value !== 'string' || !value.trim()) {
		throw new ValidationError(`${field} is required`, field);
	}
	const n = Number(value);
	if (!Number.isFinite(n)) throw new ValidationError(`${field} must be a number`, field);
	const rounded = Math.round(n * 100) / 100;
	if (rounded <= 0) throw new ValidationError(`${field} must be greater than zero`, field);
	if (rounded > 200) throw new ValidationError(`${field} is implausibly large`, field);
	return rounded;
}

/**
 * Signed hours, for admin ledger grants and deductions — unlike `hours()`,
 * zero and negative values are allowed (a deduction for a fulfilled claim is
 * a negative amount), but the database's own sign-matches-type constraint is
 * still the real guard: this only rejects garbage before it gets there.
 */
export function signedHours(value: FormDataEntryValue | null, field: string): number {
	if (typeof value !== 'string' || !value.trim()) {
		throw new ValidationError(`${field} is required`, field);
	}
	const n = Number(value);
	if (!Number.isFinite(n)) throw new ValidationError(`${field} must be a number`, field);
	if (n === 0) throw new ValidationError(`${field} cannot be zero`, field);
	if (Math.abs(n) > 200) throw new ValidationError(`${field} is implausibly large`, field);
	return Math.round(n * 4) / 4;
}

/**
 * A plausible email address — deliberately loose (no DNS/MX check, no
 * confirmation send). Good enough for a mailing-list capture; not a claim
 * that the address is real or reachable.
 */
export function email(value: FormDataEntryValue | null, field: string): string {
	const raw = text(value, field, { max: 320, required: true })!;
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
		throw new ValidationError(`${field} must be a valid email address`, field);
	}
	return raw.toLowerCase();
}

export function uuid(value: string | undefined, field: string): string {
	const re = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
	if (!value || !re.test(value)) throw new ValidationError(`Invalid ${field}`, field);
	return value;
}

export function oneOf<T extends string>(
	value: FormDataEntryValue | null,
	allowed: readonly T[],
	field: string
): T {
	if (typeof value !== 'string' || !allowed.includes(value as T)) {
		throw new ValidationError(`Invalid ${field}`, field);
	}
	return value as T;
}

/**
 * Raster images only. An SVG can carry script, and the type comes from the
 * browser, so this is a list of what's allowed rather than `image/*`.
 */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'] as const;

export function isAllowedImage(file: File): boolean {
	return (IMAGE_TYPES as readonly string[]).includes(file.type.toLowerCase());
}
