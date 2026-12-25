import { isBannedParticipant } from '$lib/server/ban';
import { connectionStatus } from '$lib/server/hackatime';
import { countBuilders } from '$lib/server/queries';
import type { LayoutServerLoad } from './$types';

/**
 * Exposes a minimal, non-sensitive view of the current user to every page.
 * Deliberately omits tokens, ids and anything else the browser has no need for.
 */
export const load: LayoutServerLoad = async ({ locals }) => {
	// the live counter in the nav; if it can't load it just doesn't show
	const builders = await countBuilders().catch(() => null);

	// Request time for the closing countdown, so SSR and hydration share one clock.
	const serverNow = Date.now();

	if (!locals.user) return { currentUser: null, builders, serverNow };

	// Drives the "Connect Hackatime" button in the nav — a boolean, no tokens.
	const hackatime = await connectionStatus(locals.user.id);

	return {
		builders,
		serverNow,
		currentUser: {
			displayName: locals.user.display_name,
			isAdmin: locals.user.role === 'admin',
			isReviewer: locals.user.role === 'reviewer',
			hackatimeConnected: hackatime.connected,
			banned: isBannedParticipant(locals.user)
		}
	};
};
