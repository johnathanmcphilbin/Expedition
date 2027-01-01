import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Public Irish student sign-ups are gone. Old links land on the homepage. */
export const load: PageServerLoad = () => {
	redirect(308, '/');
};
