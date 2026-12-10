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

describe.skipIf(!live)('0053 galway migration', () => {
	it('applies on a fresh database and again after a partial run that left a narrower origin check', () => {
		const pre = 'expedition_pre52_galway';
		const fresh = 'expedition_galway_fresh';
		const partial = 'expedition_galway_partial';
		const galway = 'galway_src_migfix';
		for (const name of [pre, fresh, partial, galway]) {
			psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${name}`]);
		}
		psql('postgres', ['-c', `CREATE DATABASE ${pre}`]);
		psql(pre, ['-f', 'scripts/dev/prepare-plain-postgres.sql']);
		for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql') && name < '0053').sort()) {
			psql(pre, ['-f', `supabase/migrations/${file}`]);
		}
		psql('postgres', ['-c', `CREATE DATABASE ${fresh} TEMPLATE ${pre}`]);
		psql('postgres', ['-c', `CREATE DATABASE ${partial} TEMPLATE ${pre}`]);

		psql(fresh, ['-f', 'supabase/migrations/0053_galway_reviews.sql']);
		psql(fresh, ['-f', 'supabase/migrations/0053_galway_reviews.sql']);
		expect(originAllowsGalway(fresh)).toBe(true);
		expect(originCheckCount(fresh)).toBe(1);
		expect(galwayWriteArgs(fresh)).not.toContain('default');

		// The failed production run committed the columns, indexes, grants table
		// and helper functions, then stopped. A check with another name that
		// only allows expedition would still reject galway.
		psql(
			partial,
			['-c', `alter table submission_queue
         add column if not exists origin text not null default 'expedition',
         add column if not exists galway_id bigint,
         add column if not exists team_members text,
         add column if not exists ai_used boolean not null default false,
         add column if not exists screenshot_url text;
       alter table submission_queue
         add constraint submission_queue_origin_legacy check (origin in ('expedition'));
       alter table submission_queue
         add constraint submission_queue_origin_check check (origin in ('expedition', 'galway'));
       create unique index if not exists submission_queue_galway_id_idx
         on submission_queue (galway_id) where galway_id is not null;
       create table if not exists galway_review_grants (
         slot text primary key check (slot in ('johnny', 'shadow', 'amu')),
         user_id uuid references users (id) on delete set null,
         note text,
         constraint galway_review_grants_resolved check (user_id is not null or note is not null)
       );
       create or replace function can_review_galway(p_user_id uuid) returns boolean
       language sql stable as $$ select false $$;`
			]
		);
		expect(originAllowsGalway(partial)).toBe(false);

		psql(partial, ['-f', 'supabase/migrations/0053_galway_reviews.sql']);
		expect(originAllowsGalway(partial)).toBe(true);
		expect(originCheckCount(partial)).toBe(1);
		expect(galwayWriteArgs(partial)).not.toContain('default');
		psql(partial, ['-f', 'supabase/migrations/0053_galway_reviews.sql']);
		expect(originAllowsGalway(partial)).toBe(true);

		psql('postgres', ['-c', `CREATE DATABASE ${galway}`]);
		psql(
			galway,
			['-c', `create table submissions (
         id bigint primary key,
         status text not null,
         hackclub_id text,
         slack_id text,
         email text,
         first_name text,
         last_name text,
         project_name text,
         code_url text,
         playable_url text,
         description text,
         team_members text,
         screenshot_url text,
         birthday date,
         address1 text, address2 text, city text, state text, country text, zip text,
         elevenlabs_use text,
         created_at timestamptz not null,
         screenshot_bytes bytea
       );
       insert into submissions values (
         1, 'rejected', 'ident!migfix', null, 'mig@example.com', 'Mig', 'Fix', 'Lamp',
         'https://example.com/code', 'https://example.com/play', 'A description that is long enough to import.',
         'Mig', null, null, null, null, null, null, null, null, '',
         '2026-12-06T12:00:00Z',
         decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
       );`]
		);
		const imported = spawnSync(
			'psql',
			[url(fresh), '-v', 'ON_ERROR_STOP=1', '-f', 'supabase/oneoff/20261210_galway_projects.sql'],
			{
				encoding: 'utf8',
				env: {
					...process.env,
					DATABASE_URL: url(fresh),
					GALWAY_DATABASE_URL: url(galway)
				}
			}
		);
		const importText = `${imported.stdout ?? ''}${imported.stderr ?? ''}`;
		if (imported.status !== 0) throw new Error(importText);
		expect(importText).toContain('galway_projects_found 1');
		expect(importText).toContain('galway_projects_imported 1');
		expect(importText).toContain('galway_screenshots_stored 1');
		expect(importText).not.toContain('mig@example.com');
		expect(importText).not.toContain('Mig');
		const stored = psql(fresh, ['-c', `select origin, screenshot_type from submission_queue where galway_id = 1`]);
		expect(stored).toContain('galway');
		expect(stored).toContain('image/png');

		for (const name of [pre, fresh, partial, galway]) {
			psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${name}`]);
		}
	});
});

function originAllowsGalway(db: string): boolean {
	const result = spawnSync(
		'psql',
		[
			url(db),
			'-v',
			'ON_ERROR_STOP=1',
			'-c',
			`begin;
       select set_config('expedition.galway_import', '1', true);
       insert into users (hackclub_id) values ('ident!origin-probe')
         on conflict (hackclub_id) do nothing;
       insert into submission_queue (
         user_id, hackatime_user_id, project_name, code_url, playable_url, description,
         first_name, last_name, email, github_username, origin
       ) values (
         (select id from users where hackclub_id = 'ident!origin-probe'),
         '', 'Probe', 'https://example.com/c', 'https://example.com/p', 'A description long enough.',
         'P', 'Q', 'probe@example.com', '', 'galway'
       );
       rollback;`
		],
		{ encoding: 'utf8' }
	);
	return result.status === 0;
}

function originCheckCount(db: string): number {
	const text = psql(db, [
		'-tA',
		'-c',
		`select count(*)
     from pg_constraint c
     join pg_class rel on rel.oid = c.conrelid
     where rel.relname = 'submission_queue'
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ~* '\\morigin\\M'`
	]);
	return Number(text.trim());
}

function galwayWriteArgs(db: string): string {
	return psql(db, [
		'-tA',
		'-c',
		`select pg_get_function_arguments(p.oid)
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'galway_write'`
	]);
}
