/**
 * A builder's page on Telescreen, Hack Club's fraud-check tool.
 *
 * After Telescreen resolves a person, the address bar shows
 * `/subjects/<uuid>`. That UUID is Telescreen's own subject row (random,
 * version 4). It is not something Expedition can derive:
 *   - `users.hackclub_id` is the Hack Club Auth OIDC `sub`, shaped `ident!…`
 *   - `users.id` is Expedition's own row id
 *
 * Telescreen accepts two identifiers this app already stores in that same
 * path. Slack member ids are what Halflife's review screen redirects with,
 * and Stardance's helper (with tests) also accepts a numeric Hackatime user
 * id. Slack wins when both are on file. Anything else returns null: no
 * guessed link, and no identity id, email, or local user id in the path.
 *
 * https://telescreen.hackclub.com/subjects/U080A3QP42C
 * https://telescreen.hackclub.com/subjects/26105
 */

const TELESCREEN_ORIGIN = 'https://telescreen.hackclub.com';

/** Workspace members are U…, Enterprise Grid users are W…. */
const SLACK_MEMBER_ID = /^[UW][A-Z0-9]{8,32}$/;
/** Hackatime's `/authenticated/me` id, which Telescreen looks up numerically. */
const HACKATIME_USER_ID = /^[0-9]{1,12}$/;

export function telescreenSubjectUrl(ids: {
	slackId?: string | null;
	hackatimeUserId?: string | null;
}): string | null {
	const slackId = ids.slackId?.trim().toUpperCase() ?? '';
	if (SLACK_MEMBER_ID.test(slackId)) {
		return `${TELESCREEN_ORIGIN}/subjects/${encodeURIComponent(slackId)}`;
	}
	const hackatimeUserId = ids.hackatimeUserId?.trim() ?? '';
	if (HACKATIME_USER_ID.test(hackatimeUserId)) {
		return `${TELESCREEN_ORIGIN}/subjects/${encodeURIComponent(hackatimeUserId)}`;
	}
	return null;
}
