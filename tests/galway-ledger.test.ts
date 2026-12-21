import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';

function psqlWorks(): boolean {
	try {
		execFileSync('psql', ['-d', 'postgres', '-c', 'select 1'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

const live = psqlWorks();
const dbUser = userInfo().username;
const url = (db: string) => `postgresql://${dbUser}@/${db}?host=/var/run/postgresql`;

function psql(db: string, args: string[], sql?: string): string {
	const result = spawnSync('psql', [url(db), '-v', 'ON_ERROR_STOP=1', ...args], {
		encoding: 'utf8',
		input: sql
	});
	const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
	if (result.status !== 0) throw new Error(text);
	return text;
}

describe.skipIf(!live)('0056 galway hours leave the Expedition ledger', () => {
	it('reverses galway credits once, and later Galway writes never credit hours', () => {
		const name = 'expedition_galway_ledger';
		psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${name}`]);
		psql('postgres', ['-c', `CREATE DATABASE ${name}`]);
		psql(name, ['-f', 'scripts/dev/prepare-plain-postgres.sql']);
		for (const file of readdirSync('supabase/migrations').filter((n) => n.endsWith('.sql') && n < '0056').sort()) {
			psql(name, ['-f', `supabase/migrations/${file}`]);
		}

		psql(
			name,
			['-c', `begin;
       select set_config('expedition.galway_import', '1', true);
       insert into users (hackclub_id, display_name, role) values
         ('ident!galway-owner', 'Owner Person', 'participant'),
         ('ident!galway-reviewer', 'Johnny Reviewer', 'reviewer');
       insert into galway_review_grants (slot, user_id)
       values ('johnny', (select id from users where hackclub_id = 'ident!galway-reviewer'));
       insert into submission_queue (
         user_id, hackatime_user_id, project_name, code_url, playable_url, description,
         first_name, last_name, email, github_username, origin, status, approved_hours
       ) values (
         (select id from users where hackclub_id = 'ident!galway-owner'),
         '', 'Lamp', 'https://example.com/c', 'https://example.com/p',
         'A description long enough to keep.',
         'Owner', 'Person', 'owner@example.com', '', 'galway', 'sent', 5
       );
       commit;`]
		);

		const owner = psql(name, ['-tA', '-c', `select id from users where hackclub_id = 'ident!galway-owner'`]).trim();
		const reviewer = psql(name, ['-tA', '-c', `select id from users where hackclub_id = 'ident!galway-reviewer'`]).trim();
		const queue = psql(name, ['-tA', '-c', `select id from submission_queue where origin = 'galway'`]).trim();

		psql(
			name,
			['-c', `insert into hackclub_submissions (airtable_record_id, user_id)
       values ('galway:${queue}', '${owner}');
       insert into submission_reviews (
         airtable_record_id, user_id, hackatime_project, approved_hours, status, reviewer_id, reviewed_at
       ) values (
         'galway:${queue}', '${owner}', 'Lamp', 5, 'approved', '${reviewer}', now()
       );
       insert into hour_transactions (user_id, amount, type, reference_id, note)
       values (
         '${owner}', 5, 'checkpoint_approved',
         (select id from submission_reviews where airtable_record_id = 'galway:${queue}'),
         'Hack Club submission approved'
       );
       insert into hour_transactions (user_id, amount, type, reference_id, note)
       values (
         '${owner}', 2.5, 'manual_adjustment',
         (select id from submission_reviews where airtable_record_id = 'galway:${queue}'),
         'Galway hours set to 7.50'
       );`]
		);
		expect(balance(name, owner)).toBe('7.50');
		expect(progress(name, owner)).toBe('7.50');

		psql(name, ['-f', 'supabase/migrations/0056_galway_no_expedition_hours.sql']);
		expect(balance(name, owner)).toBe('0.00');
		expect(progress(name, owner)).toBe('0.00');
		expect(reviewStatus(name, queue)).toBe('pending');
		const adjustments = psql(name, [
			'-tA',
			'-c',
			`select count(*) from hour_transactions
       where user_id = '${owner}' and type = 'manual_adjustment' and amount < 0`
		]).trim();
		expect(adjustments).toBe('1');

		psql(name, ['-f', 'supabase/migrations/0056_galway_no_expedition_hours.sql']);
		expect(balance(name, owner)).toBe('0.00');
		expect(
			psql(name, [
				'-tA',
				'-c',
				`select count(*) from hour_transactions
         where user_id = '${owner}' and type = 'manual_adjustment' and amount < 0`
			]).trim()
		).toBe('1');

		psql(
			name,
			['-c', `select galway_write(
         '${reviewer}'::uuid, '${queue}'::uuid, null, false,
         null, null, null, 'https://example.com/c', 'https://example.com/p',
         'A description long enough to keep.', false, 11);`]
		);
		expect(balance(name, owner)).toBe('0.00');

		const refused = spawnSync(
			'psql',
			[url(name), '-v', 'ON_ERROR_STOP=1', '-c', `select review_hackclub_submission(
         (select id from submission_reviews where airtable_record_id = 'galway:${queue}'),
         '${reviewer}'::uuid, 'approved', 5, null, 'Nice.', null);`],
			{ encoding: 'utf8' }
		);
		expect(`${refused.stdout ?? ''}${refused.stderr ?? ''}`).toContain('galway projects do not credit expedition hours');
		expect(refused.status).not.toBe(0);
		expect(balance(name, owner)).toBe('0.00');

		psql(
			name,
			['-c', `select galway_store_airtable_id('${reviewer}'::uuid, '${queue}'::uuid, 'recABCDEFGHIJKLMN');`]
		);
		expect(psql(name, ['-tA', '-c', `select airtable_record_id from submission_queue where id = '${queue}'`]).trim()).toBe(
			'recABCDEFGHIJKLMN'
		);
		psql(
			name,
			['-c', `select galway_store_airtable_id('${reviewer}'::uuid, '${queue}'::uuid, 'recABCDEFGHIJKLMN');`]
		);
		const duplicate = spawnSync(
			'psql',
			[url(name), '-v', 'ON_ERROR_STOP=1', '-c', `select galway_store_airtable_id(
         '${reviewer}'::uuid, '${queue}'::uuid, 'recZZZZZZZZZZZZZZ');`],
			{ encoding: 'utf8' }
		);
		expect(`${duplicate.stdout ?? ''}${duplicate.stderr ?? ''}`).toContain('already has an airtable record');
		expect(duplicate.status).not.toBe(0);

		psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${name}`]);
	}, 180000);
});

function balance(db: string, owner: string): string {
	return psql(db, [
		'-tA',
		'-c',
		`select coalesce(sum(amount), 0)::numeric(6,2) from hour_transactions where user_id = '${owner}'`
	]).trim();
}

function progress(db: string, owner: string): string {
	return psql(db, [
		'-tA',
		'-c',
		`select hours_earned::numeric(6,2) from user_expedition_progress where user_id = '${owner}'`
	]).trim();
}

function reviewStatus(db: string, queue: string): string {
	return psql(db, [
		'-tA',
		'-c',
		`select status from submission_reviews where airtable_record_id = 'galway:${queue}'`
	]).trim();
}
