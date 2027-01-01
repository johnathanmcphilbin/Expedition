import type { PageServerLoad } from './$types';
import { submissionsClosedFor } from '$lib/closing';

export const load: PageServerLoad = async ({ locals }) => {
	return {
		submissionsClosed: submissionsClosedFor(locals.user?.id)
	};
};
