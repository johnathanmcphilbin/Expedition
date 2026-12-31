import { redirect, type Handle, type RequestEvent } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { BANNED_MESSAGE, bannedParticipantDecision } from '$lib/server/ban';
import { writeFrozen } from '$lib/server/maintenance';
import { readSession } from '$lib/server/session';

/**
 * Form `enhance` and `__data.json` navigations JSON-parse the response.
 * A plain-text refusal becomes Firefox's "JSON.parse: unexpected character"
 * error page, which hides the real reason the write was refused.
 */
function clientExpectsJson(event: RequestEvent): boolean {
	if (event.url.pathname.endsWith('/__data.json')) return true;
	if (event.request.headers.get('x-sveltekit-action') === 'true') return true;
	return (event.request.headers.get('accept') ?? '').includes('application/json');
}

function refusedWrite(event: RequestEvent, status: number, message: string, extra: Record<string, string> = {}) {
	const headers = { 'cache-control': 'no-store', ...extra };
	if (clientExpectsJson(event)) {
		const body = event.url.pathname.endsWith('/__data.json')
			? { message }
			: { type: 'error', error: { message } };
		return new Response(JSON.stringify(body), {
			status,
			headers: { ...headers, 'content-type': 'application/json' }
		});
	}
	return new Response(`${message}\n`, {
		status,
		headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' }
	});
}

/**
 * Resolves the current user once per request from the session cookie and puts
 * it on `locals`. This is the single source of identity for every server load
 * function and form action — nothing downstream reads a user id or role from
 * the request body or query string.
 *
 * `MAINTENANCE_MODE` freezes writes (everything except GET and HEAD) so a
 * database cutover can copy a quiet source. Reads, including file downloads,
 * keep working.
 */
export const handle: Handle = async ({ event, resolve }) => {
	if (writeFrozen(event.request.method, env.MAINTENANCE_MODE)) {
		return refusedWrite(event, 503, 'Expedition is in read-only maintenance. Try again shortly.', {
			'retry-after': '120'
		});
	}
	event.locals.user = await readSession(event.cookies);
	const ban = bannedParticipantDecision(event.locals.user, event.url.pathname, event.request.method);
	if (ban === 'redirect') redirect(303, '/banned');
	if (ban === 'block') {
		return refusedWrite(event, 403, BANNED_MESSAGE);
	}
	const response = await resolve(event);

	// No framing (clickjacking on admin buttons), no MIME sniffing, no full
	// URLs leaking to other sites, HTTPS only once it's been seen.
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	if (event.url.protocol === 'https:') {
		response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
	}
	// signed-in pages carry personal data; never let a shared cache keep them
	if (event.locals.user && !response.headers.has('cache-control')) {
		response.headers.set('Cache-Control', 'private, no-store');
	}
	return response;
};
