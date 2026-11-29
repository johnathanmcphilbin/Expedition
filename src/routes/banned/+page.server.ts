import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { BANNED_MESSAGE, isBannedParticipant } from '$lib/server/ban';
import { requireUser } from '$lib/server/guards';

/** The only page a banned participant is sent to. Staff are not banned. */
export const load: PageServerLoad = async ({ locals }) => {
	const user = requireUser(locals, '/banned');
	if (!isBannedParticipant(user)) {
		redirect(303, user.role === 'admin' ? '/admin' : user.role === 'reviewer' ? '/admin/reviews' : '/dashboard');
	}
	return { message: BANNED_MESSAGE };
};
