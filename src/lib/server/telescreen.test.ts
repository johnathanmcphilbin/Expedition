import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { telescreenSubjectUrl } from './telescreen';

describe('telescreen subject url', () => {
	it('links a Slack member id, uppercased, and prefers it over Hackatime', () => {
		expect(telescreenSubjectUrl({ slackId: 'u080a3qp42c', hackatimeUserId: '26105' })).toBe(
			'https://telescreen.hackclub.com/subjects/U080A3QP42C'
		);
		expect(telescreenSubjectUrl({ slackId: ' W0123456789 ' })).toBe(
			'https://telescreen.hackclub.com/subjects/W0123456789'
		);
	});

	it('falls back to a numeric Hackatime user id', () => {
		expect(telescreenSubjectUrl({ slackId: null, hackatimeUserId: '26105' })).toBe(
			'https://telescreen.hackclub.com/subjects/26105'
		);
	});

	it('returns nothing for an identity id, an email, a local user id, or a blank', () => {
		expect(telescreenSubjectUrl({ slackId: 'ident!A9f3lz6', hackatimeUserId: 'ident!A9f3lz6' })).toBeNull();
		expect(telescreenSubjectUrl({ slackId: 'ada@example.com' })).toBeNull();
		expect(telescreenSubjectUrl({ slackId: '93bae9bd-faef-42e8-b4e6-f4e38ead5466' })).toBeNull();
		expect(telescreenSubjectUrl({ hackatimeUserId: '93bae9bd-faef-42e8-b4e6-f4e38ead5466' })).toBeNull();
		expect(telescreenSubjectUrl({ slackId: 'U1', hackatimeUserId: '' })).toBeNull();
		expect(telescreenSubjectUrl({})).toBeNull();
		expect(telescreenSubjectUrl({ slackId: null, hackatimeUserId: null })).toBeNull();
	});

	it('is only built for someone who can fraud-check, and the review page hides it otherwise', () => {
		const page = readFileSync(new URL('../../routes/admin/reviews/+page.server.ts', import.meta.url), 'utf8');
		const built = page.indexOf('const telescreenUrl');
		const load = page.slice(built, page.indexOf('return {', built));
		expect(load).toContain('canFraudCheck(viewer)');
		expect(load).toContain('telescreenSubjectUrl');
		expect(load).not.toContain('hackclub_id');

		const view = readFileSync(new URL('../../routes/admin/reviews/+page.svelte', import.meta.url), 'utf8');
		const link = view.slice(view.indexOf('snippet telescreenLink'), view.indexOf('snippet flagPanel'));
		expect(link).toContain('data.canFraudCheck');
		expect(link).toContain('data.telescreenUrl');
		expect(link).toContain('Open in Telescreen');
		expect(link.indexOf('data.canFraudCheck')).toBeLessThan(link.indexOf('data.telescreenUrl'));
	});
});
