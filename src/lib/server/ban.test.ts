import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BANNED_MESSAGE, banPatch, bannedParticipantDecision, isBannedParticipant } from './ban';

const banned = { role: 'participant' as const, banned_at: '2026-11-28T12:00:00.000Z' };
const clear = { role: 'participant' as const, banned_at: null };

describe('who a ban applies to', () => {
	it('blocks a participant with a ban timestamp', () => {
		expect(isBannedParticipant(banned)).toBe(true);
	});

	it('leaves everyone else alone', () => {
		expect(isBannedParticipant(null)).toBe(false);
		expect(isBannedParticipant(undefined)).toBe(false);
		expect(isBannedParticipant(clear)).toBe(false);
		expect(isBannedParticipant({ role: 'participant' })).toBe(false);
		expect(isBannedParticipant({ role: 'admin', banned_at: banned.banned_at })).toBe(false);
		expect(isBannedParticipant({ role: 'reviewer', banned_at: banned.banned_at })).toBe(false);
	});
});

describe('banned participant requests', () => {
	const posts = ['/submit-to-hackclub', '/claim', '/claim/stickers', '/dashboard', '/checkpoint', '/join', '/your-hours'];

	it('refuses participant writes and sends reads to the ban page', () => {
		for (const path of posts) {
			expect(bannedParticipantDecision(banned, path, 'POST')).toBe('block');
			expect(bannedParticipantDecision(banned, path, 'GET')).toBe('redirect');
		}
		expect(bannedParticipantDecision(banned, '/dashboard/__data.json', 'GET')).toBe('block');
	});

	it('still lets them see the ban page, sign out, and load assets', () => {
		expect(bannedParticipantDecision(banned, '/banned', 'GET')).toBe('allow');
		expect(bannedParticipantDecision(banned, '/banned/', 'HEAD')).toBe('allow');
		expect(bannedParticipantDecision(banned, '/banned/__data.json', 'GET')).toBe('allow');
		expect(bannedParticipantDecision(banned, '/banned', 'POST')).toBe('block');
		expect(bannedParticipantDecision(banned, '/auth/logout', 'POST')).toBe('allow');
		expect(bannedParticipantDecision(banned, '/auth/logout', 'GET')).toBe('redirect');
		expect(bannedParticipantDecision(banned, '/logo.png', 'GET')).toBe('allow');
		expect(bannedParticipantDecision(banned, '/_app/immutable/chunks/app.js', 'GET')).toBe('allow');
		expect(bannedParticipantDecision(banned, '/logo.png', 'POST')).toBe('block');
	});

	it('does not apply to admins, reviewers, or someone who is not banned', () => {
		for (const user of [
			{ role: 'admin' as const, banned_at: banned.banned_at },
			{ role: 'reviewer' as const, banned_at: banned.banned_at },
			clear,
			null
		]) {
			expect(bannedParticipantDecision(user, '/claim', 'POST')).toBe('allow');
			expect(bannedParticipantDecision(user, '/dashboard', 'GET')).toBe('allow');
			expect(bannedParticipantDecision(user, '/submit-to-hackclub', 'POST')).toBe('allow');
		}
	});
});

describe('admin ban and unban', () => {
	const now = '2026-11-28T12:00:00.000Z';
	const adminId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

	it('bans a participant with a reason and who did it', () => {
		const result = banPatch({ ban: true, reason: '  Fraud, per Johnny  ', adminId, targetRole: 'participant', now });
		expect(result).toEqual({
			ok: true,
			patch: { banned_at: now, banned_reason: 'Fraud, per Johnny', banned_by: adminId }
		});
		if (result.ok) expect(Object.keys(result.patch).sort()).toEqual(['banned_at', 'banned_by', 'banned_reason']);
	});

	it('requires a reason and will not ban staff', () => {
		expect(banPatch({ ban: true, reason: '   ', adminId, targetRole: 'participant', now })).toEqual({
			ok: false,
			message: 'A reason is required.'
		});
		expect(banPatch({ ban: true, reason: 'x'.repeat(501), adminId, targetRole: 'participant', now }).ok).toBe(false);
		expect(banPatch({ ban: true, reason: 'Fraud', adminId, targetRole: 'admin', now }).ok).toBe(false);
		expect(banPatch({ ban: true, reason: 'Fraud', adminId, targetRole: 'reviewer', now }).ok).toBe(false);
	});

	it('unbans by clearing every ban column and nothing else', () => {
		const result = banPatch({ ban: false, reason: null, adminId, targetRole: 'participant', now });
		expect(result).toEqual({
			ok: true,
			patch: { banned_at: null, banned_reason: null, banned_by: null }
		});
		if (result.ok) expect(Object.keys(result.patch)).toHaveLength(3);
		expect(BANNED_MESSAGE).toBe('Your account has been banned from Expedition');
	});
});

describe('migration 0050', () => {
	const sql = readFileSync(new URL('../../../supabase/migrations/0050_bans.sql', import.meta.url), 'utf8');

	it('only adds the ban columns and does not delete rows', () => {
		expect(sql).toMatch(/add column if not exists banned_at/);
		expect(sql).toMatch(/add column if not exists banned_reason/);
		expect(sql).toMatch(/add column if not exists banned_by/);
		expect(sql).not.toMatch(/\bdrop\s+(table|column|view)\b/i);
		expect(sql).not.toMatch(/\bdelete\s+from\b/i);
	});
});
