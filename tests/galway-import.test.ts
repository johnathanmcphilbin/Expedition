import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';

const countSql = readFileSync('supabase/oneoff/galway_count_only.psql', 'utf8');
const importSql = readFileSync('supabase/oneoff/20261210_galway_projects.sql', 'utf8');
const dockerfile = readFileSync('deploy/migrate/Dockerfile', 'utf8');

const png =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function psqlWorks(): boolean {
	try {
		execFileSync('psql', ['-d', 'postgres', '-c', 'select 1'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

const live = psqlWorks();

describe('galway import scripts stay free of submission data', () => {
	it('counts Galway with a read-only session and prints no row text', () => {
		expect(countSql).toContain('\\getenv galway_url GALWAY_DATABASE_URL');
		expect(countSql).toContain('begin read only;');
		expect(countSql).toContain('galway_submissions_total');
		expect(countSql).toContain('galway_with_hackclub_id');
		expect(countSql).toContain('galway_with_email');
		expect(countSql).toContain('galway_with_slack_id');
		expect(countSql).toContain('galway_with_elevenlabs_use');
		expect(countSql).toContain('galway_screenshots_uploaded');
		expect(countSql).toContain("galway_status_' ||");
		expect(countSql).not.toMatch(/insert into/i);
		expect(countSql).not.toContain('paste');
	});

	it('loads submissions at run time and grants amu by Slack id', () => {
		expect(importSql).toContain('\\getenv galway_url GALWAY_DATABASE_URL');
		expect(importSql).toContain('\\getenv expedition_url DATABASE_URL');
		expect(importSql).toContain('begin read only;');
		expect(importSql).toContain("TO '/tmp/galway-import.csv'");
		expect(importSql).toContain("FROM '/tmp/galway-import.csv'");
		expect(importSql).toContain('rm -f /tmp/galway-import.csv');
		expect(importSql).toContain('slack_id = v_amu_slack');
		expect(importSql).toContain("v_amu_slack text := 'U091M21518T'");
		expect(importSql).not.toMatch(/display_name\s*=\s*'amu'/i);
		expect(importSql).not.toMatch(/paste/i);
		expect(importSql).not.toMatch(/insert into galway_snapshot/i);
		expect(importSql).toContain("bucket, path, content_type, size, bytes");
		expect(importSql).toContain("'submission-screenshots'");
		expect(importSql).not.toMatch(/where\s+status\s*=/i);
		expect(dockerfile).toContain('COPY supabase/oneoff supabase/oneoff');
		expect(dockerfile).toContain('galway_count_only.psql');
		expect(dockerfile).toContain('20261210_galway_projects.sql');
	});
});

describe.skipIf(!live)('galway psql import against local databases', () => {
	it('counts, imports rejected rows, stores screenshot bytes, and stays idempotent', () => {
		const suffix = 'gimp';
		const galwayDb = `galway_${suffix}`;
		const expeditionDb = `expedition_${suffix}`;
		const run = (db: string, sql: string) =>
			execFileSync('psql', ['-d', db, '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
		execFileSync('psql', ['-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${galwayDb}`], { stdio: 'ignore' });
		execFileSync('psql', ['-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${expeditionDb}`], { stdio: 'ignore' });
		execFileSync('psql', ['-d', 'postgres', '-c', `CREATE DATABASE ${galwayDb}`], { stdio: 'ignore' });
		execFileSync('psql', ['-d', 'postgres', '-c', `CREATE DATABASE ${expeditionDb}`], { stdio: 'ignore' });

		run(
			galwayDb,
			`create table submissions (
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
        address1 text,
        address2 text,
        city text,
        state text,
        country text,
        zip text,
        elevenlabs_use text,
        created_at timestamptz not null,
        screenshot_bytes bytea
      );
      insert into submissions values
        (1, 'pending', 'ident!one', 'USLACK1', 'one@example.com', 'Ada', 'One', 'Lamp',
         'https://example.com/one', 'https://example.com/one/play', 'A project description long enough.',
         'Ada', null, '2012-01-02', '1 Street', null, 'Galway', 'Galway', 'IE', 'H91', 'used a voice model',
         '2026-12-05T10:00:00Z', decode('${png}', 'base64')),
        (2, 'rejected', 'ident!two', null, 'two@example.com', 'Bea', 'Two', 'Bell',
         'https://example.com/two', 'https://example.com/two/play', 'Another project description long enough.',
         'Bea', 'https://example.com/shot.png', null, null, null, null, null, null, null, '',
         '2026-12-06T10:00:00Z', null);`
		);

		run(
			expeditionDb,
			`create table users (
        id uuid primary key default gen_random_uuid(),
        hackclub_id text unique,
        slack_id text,
        email text,
        display_name text,
        created_at timestamptz not null default now()
      );
      insert into users (id, hackclub_id, email, display_name) values
        ('b7226136-59a6-4680-8a4a-67434caa2953', 'ident!shadow', 'shadow@example.com', 'Anjali');
      insert into users (hackclub_id, slack_id, email, display_name) values
        ('ident!johnny', null, 'johnny@hackclub.com', 'Johnny'),
        ('ident!amu', 'U091M21518T', 'amu@example.com', 'Not The Display Name');
      create function normalise_email(e text) returns text language sql immutable as $$
        select case when e is null then null else lower(btrim(e)) end $$;
      create table galway_review_grants (
        slot text primary key,
        user_id uuid references users (id),
        note text,
        constraint galway_review_grants_resolved check (user_id is not null or note is not null)
      );
      create table submission_queue (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null references users (id),
        hackatime_user_id text not null,
        project_name text not null,
        hackatime_projects text[] not null default '{}',
        hardware boolean not null default false,
        code_url text not null,
        playable_url text not null,
        description text not null,
        first_name text not null,
        last_name text not null,
        email text not null,
        github_username text not null,
        birthday date,
        address_line1 text,
        address_line2 text,
        city text,
        state text,
        country text,
        zip text,
        screenshot_path text,
        screenshot_type text,
        screenshot_name text,
        justifications jsonb not null default '{}',
        origin text not null default 'expedition',
        galway_id bigint,
        team_members text,
        ai_used boolean not null default false,
        screenshot_url text,
        created_at timestamptz not null default now()
      );
      create unique index submission_queue_galway_id_idx on submission_queue (galway_id) where galway_id is not null;
      create function submission_queue_galway_guard() returns trigger language plpgsql as $$
      begin
        if new.origin = 'galway' and current_setting('expedition.galway_import', true) is distinct from '1' then
          raise exception 'blocked';
        end if;
        return new;
      end $$;
      create trigger submission_queue_galway_guard before insert or update on submission_queue
        for each row execute function submission_queue_galway_guard();
      create table files (
        bucket text not null,
        path text not null,
        content_type text,
        size bigint not null,
        bytes bytea not null,
        primary key (bucket, path),
        constraint files_size_matches check (size = octet_length(bytes))
      );`
		);

		const dbUser = userInfo().username;
		const galwayUrl = `postgresql://${dbUser}@/${galwayDb}?host=/var/run/postgresql`;
		const expeditionUrl = `postgresql://${dbUser}@/${expeditionDb}?host=/var/run/postgresql`;
		const env = { ...process.env, GALWAY_DATABASE_URL: galwayUrl, DATABASE_URL: expeditionUrl };
		const psqlFile = (file: string, fileEnv: NodeJS.ProcessEnv = env) => {
			const result = spawnSync('psql', [expeditionUrl, '-v', 'ON_ERROR_STOP=1', '-f', file], {
				encoding: 'utf8',
				env: fileEnv
			});
			const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
			if (result.status !== 0) throw new Error(text);
			return text;
		};

		const counts = psqlFile('supabase/oneoff/galway_count_only.psql');
		expect(counts).toContain('galway_submissions_total 2');
		expect(counts).toContain('galway_with_hackclub_id 2');
		expect(counts).toContain('galway_with_email 2');
		expect(counts).toContain('galway_with_slack_id 1');
		expect(counts).toContain('galway_with_elevenlabs_use 1');
		expect(counts).toContain('galway_screenshots_uploaded 1');
		expect(counts).toContain('galway_status_pending 1');
		expect(counts).toContain('galway_status_rejected 1');
		expect(counts).not.toContain('one@example.com');
		expect(counts).not.toContain('Ada');
		expect(counts).not.toContain('You are now connected');

		const first = psqlFile('supabase/oneoff/20261210_galway_projects.sql');
		expect(first).toContain('galway_projects_found 2');
		expect(first).toContain('galway_projects_imported 2');
		expect(first).toContain('galway_projects_already 0');
		expect(first).toContain('galway_screenshots_stored 1');
		expect(first).toContain('galway_screenshots_skipped 0');
		expect(first).toContain('galway_users_created 2');
		expect(first).not.toContain('one@example.com');
		expect(first).not.toContain('two@example.com');
		expect(first).not.toContain('Ada');
		expect(first).not.toContain('Bea');
		expect(first).not.toContain(png);
		expect(first).not.toContain('You are now connected');
		expect(first).toMatch(/grant amu [0-9a-f-]{36}/);
		expect(first).toMatch(/grant johnny [0-9a-f-]{36}/);
		expect(first).toMatch(/grant shadow b7226136-59a6-4680-8a4a-67434caa2953/);

		const queued = run(
			expeditionDb,
			`select q.origin, q.ai_used, q.screenshot_url is not null as has_url,
        q.screenshot_path is not null as has_path, f.content_type, octet_length(f.bytes) as nbytes
       from submission_queue q
       left join files f on f.bucket = 'submission-screenshots' and f.path = q.screenshot_path
       order by q.galway_id`
		);
		expect(queued).toContain('galway');
		expect(queued).toMatch(/t\s+\|\s+f\s+\|\s+t\s+\|\s+image\/png/);
		expect(queued).toMatch(/f\s+\|\s+t\s+\|\s+f/);

		const second = psqlFile('supabase/oneoff/20261210_galway_projects.sql');
		expect(second).toContain('galway_projects_imported 0');
		expect(second).toContain('galway_projects_already 2');
		expect(second).toContain('galway_screenshots_stored 0');
		expect(second).toContain('galway_users_created 0');

		const withoutGalway = { ...env };
		delete withoutGalway.GALWAY_DATABASE_URL;
		const missing = spawnSync('psql', [expeditionUrl, '-v', 'ON_ERROR_STOP=1', '-f', 'supabase/oneoff/galway_count_only.psql'], {
			encoding: 'utf8',
			env: withoutGalway
		});
		const missingText = `${missing.status}\n${missing.stdout ?? ''}\n${missing.stderr ?? ''}`;
		expect(missing.status).not.toBe(0);
		expect(missingText).toContain('galway_count_error missing_galway_database_url');
		expect(missingText).not.toContain('one@example.com');

		execFileSync('psql', ['-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${galwayDb}`], { stdio: 'ignore' });
		execFileSync('psql', ['-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${expeditionDb}`], { stdio: 'ignore' });
	});
});
