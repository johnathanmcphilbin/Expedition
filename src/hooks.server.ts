import { redirect, type Handle } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { BANNED_MESSAGE, bannedParticipantDecision } from '$lib/server/ban';
import { writeFrozen } from '$lib/server/maintenance';
import { readSession } from '$lib/server/session';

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
		return new Response('Expedition is in read-only maintenance. Try again shortly.\n', {
			status: 503,
			headers: {
				'content-type': 'text/plain; charset=utf-8',
				'retry-after': '120',
				'cache-control': 'no-store'
			}
		});
	}
	event.locals.user = await readSession(event.cookies);
	const ban = bannedParticipantDecision(event.locals.user, event.url.pathname, event.request.method);
	if (ban === 'redirect') redirect(303, '/banned');
	if (ban === 'block') {
		return new Response(`${BANNED_MESSAGE}\n`, {
			status: 403,
			headers: {
				'content-type': 'text/plain; charset=utf-8',
				'cache-control': 'no-store'
			}
		});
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
