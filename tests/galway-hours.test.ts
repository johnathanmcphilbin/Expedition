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

describe.skipIf(!live)('galway hours can be edited', () => {
	it('saves any amount and the AI tick, including after approval', () => {
		const name = 'expedition_galway_hours';
		psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${name}`]);
		psql('postgres', ['-c', `CREATE DATABASE ${name}`]);
		psql(name, ['-f', 'scripts/dev/prepare-plain-postgres.sql']);
		for (const file of readdirSync('supabase/migrations').filter((n) => n.endsWith('.sql')).sort()) {
			psql(name, ['-f', `supabase/migrations/${file}`]);
		}

		const args = psql(name, [
			'-tA',
			'-c',
			`select pg_get_function_arguments(p.oid)
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'galway_write'`
		]);
		expect(args).toContain('p_approved_hours numeric');
		expect(args).not.toContain('default');
		const credit = psql(name, [
			'-tA',
			'-c',
			`select pg_get_functiondef(p.oid)
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'review_hackclub_submission'`
		]);
		expect(credit).not.toContain('galway hours are fixed');
		expect(credit).toContain('galway hours do not match the saved review');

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
         first_name, last_name, email, github_username, origin
       ) values (
         (select id from users where hackclub_id = 'ident!galway-owner'),
         '', 'Lamp', 'https://example.com/c', 'https://example.com/p',
         'A description long enough to keep.',
         'Owner', 'Person', 'owner@example.com', '', 'galway'
       );
       commit;`]
		);

		const ids = psql(name, [
			'-tA',
			'-c',
			`select u.hackclub_id || ' ' || u.id
       from users u
       where u.hackclub_id in ('ident!galway-owner', 'ident!galway-reviewer')
       order by u.hackclub_id`
		]).trim().split('\n');
		const owner = ids.find((line) => line.startsWith('ident!galway-owner'))!.split(' ')[1];
		const reviewer = ids.find((line) => line.startsWith('ident!galway-reviewer'))!.split(' ')[1];
		const queue = psql(name, ['-tA', '-c', `select id from submission_queue where origin = 'galway'`]).trim();

		const write = (ai: boolean, hours: string, status: string = 'null') => {
			psql(
				name,
				['-c', `select galway_write(
           '${reviewer}'::uuid,
           '${queue}'::uuid,
           ${status},
           ${ai},
           null, null, null,
           'https://example.com/c',
           'https://example.com/p',
           'A description long enough to keep.',
           false,
           ${hours}
         );`]
			);
		};

		write(true, '8');
		expect(row(name)).toEqual({ hours: '8.00', ai: 't', status: 'pending' });
		write(false, '3.1');
		expect(row(name)).toEqual({ hours: '3.10', ai: 'f', status: 'pending' });
		write(false, '7.33');
		expect(row(name)).toEqual({ hours: '7.33', ai: 'f', status: 'pending' });

		write(false, '3.25', `'sent'`);
		expect(row(name)).toEqual({ hours: '3.25', ai: 'f', status: 'sent' });

		psql(
			name,
			['-c', `insert into hackclub_submissions (airtable_record_id, user_id)
       values ('galway:${queue}', '${owner}');
       insert into submission_reviews (
         airtable_record_id, user_id, hackatime_project, approved_hours, status, reviewer_id, reviewed_at
       ) values (
         'galway:${queue}', '${owner}', 'Lamp', 3.25, 'approved', '${reviewer}', now()
       );
       insert into hour_transactions (user_id, amount, type, reference_id, note)
       values (
         '${owner}', 3.25, 'checkpoint_approved',
         (select id from submission_reviews where airtable_record_id = 'galway:${queue}'),
         'test credit'
       );`]
		);

		psql(name, ['-c', `update users set review_needs_check = true where id = '${reviewer}'`]);
		const blocked = spawnSync(
			'psql',
			[url(name), '-v', 'ON_ERROR_STOP=1', '-c', `select galway_write(
         '${reviewer}'::uuid, '${queue}'::uuid, null, true,
         null, null, null, 'https://example.com/c', 'https://example.com/p',
         'A description long enough to keep.', false, 11);`],
			{ encoding: 'utf8' }
		);
		expect(`${blocked.stdout ?? ''}${blocked.stderr ?? ''}`).toContain('an admin has to check changes to approved Galway hours');
		expect(blocked.status).not.toBe(0);
		expect(row(name)).toEqual({ hours: '3.25', ai: 'f', status: 'sent' });
		expect(balance(name, owner)).toBe('3.25');
		psql(name, ['-c', `update users set role = 'admin' where id = '${reviewer}'`]);
		write(true, '4');
		expect(row(name)).toEqual({ hours: '4.00', ai: 't', status: 'sent' });
		expect(balance(name, owner)).toBe('4.00');
		psql(name, ['-c', `update users set role = 'reviewer', review_needs_check = false where id = '${reviewer}'`]);

		write(true, '11');
		expect(row(name)).toEqual({ hours: '11.00', ai: 't', status: 'sent' });
		expect(balance(name, owner)).toBe('11.00');
		expect(reviewHours(name, queue)).toBe('11.00');

		write(false, '11');
		expect(row(name)).toEqual({ hours: '11.00', ai: 'f', status: 'sent' });
		expect(balance(name, owner)).toBe('11.00');

		const rejected = spawnSync(
			'psql',
			[url(name), '-v', 'ON_ERROR_STOP=1', '-c', `select galway_write(
         '${reviewer}'::uuid, '${queue}'::uuid, null, false,
         null, null, null, 'https://example.com/c', 'https://example.com/p',
         'A description long enough to keep.', false, 0);`],
			{ encoding: 'utf8' }
		);
		expect(`${rejected.stdout ?? ''}${rejected.stderr ?? ''}`).toContain('approved hours must be positive');
		expect(rejected.status).not.toBe(0);
		expect(row(name).hours).toBe('11.00');

		write(true, 'null');
		expect(row(name)).toEqual({ hours: '5.00', ai: 't', status: 'sent' });
		expect(balance(name, owner)).toBe('5.00');
		expect(reviewHours(name, queue)).toBe('5.00');

		psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${name}`]);
	}, 180000);
});

function row(db: string): { hours: string; ai: string; status: string } {
	const [hours, ai, status] = psql(db, [
		'-tA',
		'-F',
		'|',
		'-c',
		`select approved_hours, ai_used, status from submission_queue where origin = 'galway'`
	])
		.trim()
		.split('|');
	return { hours, ai, status };
}

function balance(db: string, owner: string): string {
	return psql(db, [
		'-tA',
		'-c',
		`select coalesce(sum(amount), 0)::numeric(6,2) from hour_transactions where user_id = '${owner}'`
	]).trim();
}

function reviewHours(db: string, queue: string): string {
	return psql(db, [
		'-tA',
		'-c',
		`select approved_hours from submission_reviews where airtable_record_id = 'galway:${queue}'`
	]).trim();
}
