<script lang="ts">
	import '$lib/styles/app.css';
	import { enhance } from '$app/forms';
	import Footer from '$lib/components/Footer.svelte';
	import { TRAVEL_RATE, TRAVEL_CAP_HOURS } from '$lib/data';
	import { skyscannerUrl } from '$lib/travel-estimates';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let grantingFor = $state<string | null>(null);
	let banningFor = $state<string | null>(null);
	const qualified = $derived(data.builders.filter((b) => b.remaining === 0).length);
	const close = $derived(data.builders.filter((b) => b.remaining > 0 && b.remaining <= 10).length);
	let findingAirports = $state(false);

	type BuilderRow = (typeof data.builders)[number];
	const sum = (k: 'approved' | 'rewards' | 'travel' | 'available') =>
		data.builders.reduce((t: number, b: BuilderRow) => t + Number(b[k]), 0);
	const round = (n: number) => Math.round(n * 100) / 100;
	// "3h", "1.5d" — waits run from hours to days
	const fmtWait = (h: number) => (h < 48 ? `${Math.round(h * 10) / 10}h` : `${Math.round((h / 24) * 10) / 10}d`);

</script>

{#snippet runningTotal(pts: { day: string; added: number; total: number }[], title: string, noun: string, note: string)}
	{@const PW = 720}
	{@const PH = 170}
	{@const pp = { l: 34, r: 40, t: 12, b: 24 }}
	{@const pmax = Math.max(1, pts[pts.length - 1].total)}
	{@const px = (i: number) => pp.l + (i / (pts.length - 1)) * (PW - pp.l - pp.r)}
	{@const py = (n: number) => pp.t + (PH - pp.t - pp.b) * (1 - n / pmax)}
	{@const line = pts.map((d, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)},${py(d.total).toFixed(1)}`).join(' ')}
	{@const last = pts[pts.length - 1]}
	{@const week = pts.slice(-7).reduce((t, d) => t + d.added, 0)}
	{@const step = Math.max(1, Math.round(pts.length / 5))}
	<section class="panel an-card wide">
		<div class="tl-head">
			<p class="section-label">{title}</p>
			<p class="legend"><span><strong>{last.total}</strong> {noun} now</span><span><strong>+{week}</strong> in the last 7 days</span></p>
		</div>
		<svg class="timeline" viewBox="0 0 {PW} {PH}" role="img" aria-label="{title} over time, {last.total} now">
			{#each [0, Math.round(pmax / 2), pmax] as t (t)}
				<line class="grid" x1={pp.l} x2={PW - pp.r} y1={py(t)} y2={py(t)} />
				<text class="axis" x={pp.l - 6} y={py(t) + 4} text-anchor="end">{t}</text>
			{/each}
			<path class="area" d="{line} L{px(pts.length - 1).toFixed(1)},{py(0)} L{px(0).toFixed(1)},{py(0)} Z" />
			<path class="line" d={line} />
			<circle class="end" cx={px(pts.length - 1)} cy={py(last.total)} r="4" />
			<text class="end-label" x={px(pts.length - 1) + 8} y={py(last.total) + 4}>{last.total}</text>
			{#each pts as d, i (d.day)}
				{@const label = new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'UTC' })}
				<g class="day">
					<title>{label}: {d.total} {noun}{d.added ? ` (+${d.added} that day)` : ''}</title>
					<rect class="hit" x={px(i) - (PW - pp.l - pp.r) / pts.length / 2} y={pp.t} width={(PW - pp.l - pp.r) / pts.length} height={PH - pp.t - pp.b} />
					<circle class="dot" cx={px(i)} cy={py(d.total)} r="4" />
				</g>
				{#if (pts.length - 1 - i) % step === 0}
					<text class="axis" x={px(i)} y={PH - 6} text-anchor="middle">{label}</text>
				{/if}
			{/each}
			<line class="base" x1={pp.l} x2={PW - pp.r} y1={py(0)} y2={py(0)} />
		</svg>
		<p class="an-sub">{note}</p>
	</section>
{/snippet}

<svelte:head><title>Admin · Expedition</title></svelte:head>

<main class="app-page">
	<div class="wrap">
		<div class="app-head">
			<h1 class="app-title">Admin</h1>
			<div class="head-actions">
				<a class="btn btn-outline" href="/admin/reviews">
					Review queue{data.pendingReviews ? ` (${data.pendingReviews})` : ''}
				</a>
				<a class="btn btn-outline" href="/admin/fulfilment">
					Fulfilment{data.claims.filter((c) => c.status === 'requested').length ? ` (${data.claims.filter((c) => c.status === 'requested').length} to send)` : ''}
				</a>
				<a class="btn btn-outline" href="/admin/arrivals">Arrivals</a>
				<a class="btn btn-outline" href="/admin/referrals">Referrals</a>
				<a class="btn btn-outline" href="/admin/owed">What you owe</a>
				<a class="btn btn-outline" href="/admin/projects">Projects</a>
				<a class="btn btn-outline" href="/admin/outreach">Outreach</a>
				<a class="btn btn-outline" href="/admin/ireland">Ireland</a>
				<a class="btn btn-outline" href="/admin/leaderboard">Leaderboard</a>
				<a class="btn btn-outline" href="/admin/checkpoints">
					Shared checkpoints{data.sharedWaiting ? ` (${data.sharedWaiting})` : ''}
				</a>
			</div>
		</div>

		<section class="stats panel">
			<div class="stats-head">
				<p class="section-label">Right now</p>
				{#await data.activity then a}
					{#if a}<span class="hint">checked {new Date(a.checkedAt).toLocaleTimeString()}</span>{/if}
				{/await}
			</div>
			{#await data.activity}
				<p class="hint">Checking everyone's Hackatime…</p>
			{:then a}
				{#if a}
					<div class="stat-grid">
						<div class="s"><span class="s-n live">{a.activeNow}</span><span class="s-k">projects being worked on now<br /><em>last 15 min</em></span></div>
						<div class="s"><span class="s-n">{a.active24h}</span><span class="s-k">worked on today<br /><em>last 24h</em></span></div>
						<div class="s"><span class="s-n">{a.active7d}</span><span class="s-k">this week</span></div>
						<div class="s"><span class="s-n">{a.connectedProjects}</span><span class="s-k">Hackatime projects connected<br /><em>by {a.builders} builders</em></span></div>
						<div class="s"><span class="s-n">{a.trackedHours}h</span><span class="s-k">tracked on connected projects</span></div>
					</div>
					<p class="see-all"><a href="/admin/projects">See every connected project with its hours →</a></p>
					{#if a.working.length}
						<details class="working">
							<summary>Worked on in the last 24 hours ({a.working.length})</summary>
							<ul>
								{#each a.working as w (w.builder + w.project)}
									<li>
										<span class="w-p">{w.project}</span>
										<span class="w-b">{w.builder} · {w.tracked}h tracked</span>
										<span class="w-t">{new Date(w.lastBeat).toLocaleString()}</span>
									</li>
								{/each}
							</ul>
						</details>
					{/if}
					{#if a.unreachable}
						<p class="hint">Couldn't reach Hackatime for {a.unreachable} builder{a.unreachable === 1 ? '' : 's'}, so they're not counted.</p>
					{/if}
				{:else}
					<p class="hint">Couldn't load Hackatime activity just now.</p>
				{/if}
			{/await}
			<div class="stat-grid small">
				<div class="s"><span class="s-n">{data.overview.signedUp ?? '–'}</span><span class="s-k">signed up</span></div>
				<div class="s"><span class="s-n">{data.overview.hackatime ?? '–'}</span><span class="s-k">connected Hackatime</span></div>
				<div class="s"><span class="s-n">{data.pendingReviews}</span><span class="s-k">waiting for review</span></div>
				<div class="s"><span class="s-n">{data.overview.checkpoints ?? '–'}</span><span class="s-k">checkpoints posted</span></div>
			</div>
		</section>

		<section class="panel">
			{#await data.dailyActive}
				<p class="section-label">Daily active projects</p>
				<p class="hint">Asking everyone's Hackatime about the last 30 days (a few seconds)…</p>
			{:then dau}
				{@const pts = dau?.days ?? []}
				{#if pts.length > 1}
					{@const DW = 720}
					{@const DH = 170}
					{@const dp = { l: 34, r: 40, t: 12, b: 24 }}
					{@const dmax = Math.max(1, ...pts.map((d) => d.projects))}
					{@const dx = (i: number) => dp.l + (i / (pts.length - 1)) * (DW - dp.l - dp.r)}
					{@const dy = (n: number) => dp.t + (DH - dp.t - dp.b) * (1 - n / dmax)}
					{@const dline = pts.map((d, i) => `${i ? 'L' : 'M'}${dx(i).toFixed(1)},${dy(d.projects).toFixed(1)}`).join(' ')}
					{@const today = pts[pts.length - 1]}
					{@const avg7 = Math.round((pts.slice(-7).reduce((t, d) => t + d.projects, 0) / 7) * 10) / 10}
					{@const peak = pts.reduce((m, d) => (d.projects > m.projects ? d : m), pts[0])}
					{@const fmtDay = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'UTC' })}
					<div class="tl-head">
						<p class="section-label">Daily active projects</p>
						<p class="legend">
							<span><strong>{today.projects}</strong> today, by {today.builders} builder{today.builders === 1 ? '' : 's'}</span>
							<span><strong>{avg7}</strong> a day this week</span>
							<span><strong>{peak.projects}</strong> at most, {fmtDay(peak.day)}</span>
						</p>
					</div>
					<svg class="timeline" viewBox="0 0 {DW} {DH}" role="img" aria-label="Expedition projects worked on each day over the last 30 days: {today.projects} today, {avg7} a day this week">
						{#each [...new Set([0, Math.round(dmax / 2), dmax])] as t (t)}
							<line class="grid" x1={dp.l} x2={DW - dp.r} y1={dy(t)} y2={dy(t)} />
							<text class="axis" x={dp.l - 6} y={dy(t) + 4} text-anchor="end">{t}</text>
						{/each}
						<path class="area" d="{dline} L{dx(pts.length - 1).toFixed(1)},{dy(0)} L{dx(0).toFixed(1)},{dy(0)} Z" />
						<path class="line" d={dline} />
						<circle class="end" cx={dx(pts.length - 1)} cy={dy(today.projects)} r="4" />
						<text class="end-label" x={dx(pts.length - 1) + 8} y={dy(today.projects) + 4}>{today.projects}</text>
						{#each pts as d, i (d.day)}
							<g class="day">
								<title>{fmtDay(d.day)}: {d.projects} project{d.projects === 1 ? '' : 's'} worked on by {d.builders} builder{d.builders === 1 ? '' : 's'}, {d.hours}h</title>
								<rect class="hit" x={dx(i) - (DW - dp.l - dp.r) / pts.length / 2} y={dp.t} width={(DW - dp.l - dp.r) / pts.length} height={DH - dp.t - dp.b} />
								<circle class="dot" cx={dx(i)} cy={dy(d.projects)} r="4" />
							</g>
							{#if (pts.length - 1 - i) % 7 === 0}
								<text class="axis" x={dx(i)} y={DH - 6} text-anchor="middle">{fmtDay(d.day)}</text>
							{/if}
						{/each}
						<line class="base" x1={dp.l} x2={DW - dp.r} y1={dy(0)} y2={dy(0)} />
					</svg>
					<p class="an-sub">Projects connected to Expedition with any coding time in Hackatime that day (UTC), like “worked on today” above but by calendar day. Hover a day for builders and hours. Today is still filling in.</p>
					{#if dau?.missing}
						<p class="hint">Still fetching history: {dau.missing} builder-days to go, so older days read low. Reload to carry on.</p>
					{/if}
				{:else}
					<p class="section-label">Daily active projects</p>
					<p class="hint">Couldn't load daily activity from Hackatime just now.</p>
				{/if}
			{/await}
		</section>

		{#await data.analytics}
			<p class="hint analytics-loading">Loading analytics…</p>
		{:then an}
			{#if an}
				<div class="analytics">
					<section class="panel an-card">
						<p class="section-label">Sign-up funnel</p>
						<ol class="funnel">
							{#each an.funnel as f, i (f.step)}
								{@const top = an.funnel[0].n || 1}
								{@const prev = i ? an.funnel[i - 1].n : f.n}
								<li title="{f.step}: {f.n} ({Math.round((f.n / top) * 100)}% of sign-ups)">
									<span class="f-step">{f.step}</span>
									<span class="f-track"><span class="f-bar" style="width:{Math.max((f.n / top) * 100, f.n ? 1 : 0)}%"></span></span>
									<span class="f-n">{f.n}</span>
									<span class="f-pct">
										{Math.round((f.n / top) * 100)}%{#if i && prev}<em> · {Math.round((f.n / prev) * 100)}% of previous</em>{/if}
									</span>
								</li>
							{/each}
						</ol>
					</section>

					<section class="panel an-card wide">
						<p class="section-label">Visits to sign-ups</p>
						{#if an.visits}
							{@const v = an.visits}
							<div class="trip-totals">
								<div><span class="lt-n">{v.visitors.toLocaleString()}</span><span class="lt-k">unique visitors since {new Date(v.since).toLocaleDateString('en-IE', { day: 'numeric', month: 'short' })}</span></div>
								<div><span class="lt-n">{v.signups.toLocaleString()}</span><span class="lt-k">signed up</span></div>
								<div><span class="lt-n">{v.conversion === null ? '–' : `${v.conversion}%`}</span><span class="lt-k">of visitors signed up</span></div>
								<div><span class="lt-n">{v.pageviews.toLocaleString()}</span><span class="lt-k">pageviews · {v.visits.toLocaleString()} visits</span></div>
							</div>
							{#each [{ key: 'visitors', label: 'Visitors per day', cls: 'sub' }, { key: 'signups', label: 'Sign-ups per day', cls: 'dec' }] as m (m.key)}
								{@const vals = v.days.map((d) => (m.key === 'visitors' ? d.visitors : d.signups))}
								{@const max = Math.max(1, ...vals)}
								<div class="mini">
									<p class="mini-label">{m.label} <span class="muted">· last 30 days · peak {max}</span></p>
									<svg class="mini-chart" viewBox="0 0 720 60" preserveAspectRatio="none" role="img" aria-label="{m.label}, last 30 days">
										{#each v.days as d, i (d.day)}
											{@const n = vals[i]}
											<g>
												<title>{new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'UTC' })}: {d.visitors} visitors, {d.signups} sign-ups{d.visitors ? ` (${Math.round((d.signups / d.visitors) * 100)}%)` : ''}</title>
												<rect class="hit" x={i * 24} y="0" width="24" height="60" />
												{#if n}<rect class="bar {m.cls}" x={i * 24 + 2} y={60 - (n / max) * 58} width="20" height={(n / max) * 58} rx="2" />{/if}
											</g>
										{/each}
									</svg>
								</div>
							{/each}
							<div class="mini-axis"><span>{v.days[0].day.slice(5)}</span><span>today</span></div>
						{:else}
							<p class="an-sub">
								Add a Plausible Stats API key as <code>PLAUSIBLE_API_KEY</code> (Plausible → Settings → API keys) to see visits here and at the top of the funnel.
							</p>
						{/if}
					</section>

					{#if an.timeline.length}
					{@const W = 720}
						{@const H = 170}
						{@const pad = { l: 28, r: 8, t: 10, b: 24 }}
						{@const max = Math.max(1, ...an.timeline.map((d) => Math.max(d.submitted, d.decided)))}
						{@const ticks = max <= 4 ? Array.from({ length: max + 1 }, (_, i) => i) : [0, Math.round(max / 2), max]}
						{@const slot = (W - pad.l - pad.r) / an.timeline.length}
						{@const bw = Math.max(2, (slot - 4) / 2)}
						{@const y = (n: number) => pad.t + (H - pad.t - pad.b) * (1 - n / max)}
						{@const totalSub = an.timeline.reduce((t, d) => t + d.submitted, 0)}
						{@const totalDec = an.timeline.reduce((t, d) => t + d.decided, 0)}
					<section class="panel an-card wide">
						<div class="tl-head">
							<p class="section-label">Submissions over the last 30 days</p>
							<p class="legend">
								<span><i class="sw sub"></i>Submitted <strong>{totalSub}</strong></span>
								<span><i class="sw dec"></i>Decided <strong>{totalDec}</strong></span>
							</p>
						</div>
						<svg class="timeline" viewBox="0 0 {W} {H}" role="img" aria-label="Submitted and decided per day over the last 30 days: {totalSub} submitted, {totalDec} decided">
							{#each ticks as t (t)}
								<line class="grid" x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />
								<text class="axis" x={pad.l - 6} y={y(t) + 4} text-anchor="end">{t}</text>
							{/each}
							{#each an.timeline as d, i (d.day)}
								{@const x = pad.l + i * slot + 2}
								{@const label = new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'UTC' })}
								<g class="day">
									<title>{label}: {d.submitted} submitted, {d.decided} decided</title>
									<rect class="hit" x={pad.l + i * slot} y={pad.t} width={slot} height={H - pad.t - pad.b} />
									{#if d.submitted}<rect class="bar sub" x={x} y={y(d.submitted)} width={bw} height={y(0) - y(d.submitted)} rx="2" />{/if}
									{#if d.decided}<rect class="bar dec" x={x + bw + 1} y={y(d.decided)} width={bw} height={y(0) - y(d.decided)} rx="2" />{/if}
									{#if (an.timeline.length - 1 - i) % 7 === 0}
										<text class="axis" x={pad.l + i * slot + slot / 2} y={H - 6} text-anchor="middle">{label}</text>
									{/if}
								</g>
							{/each}
							<line class="base" x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} />
						</svg>
						<details class="tl-table">
							<summary>Show as a table</summary>
							<table class="tracks-table">
								<thead><tr><th>Day</th><th>Submitted</th><th>Decided</th></tr></thead>
								<tbody>
									{#each an.timeline.filter((d) => d.submitted || d.decided) as d (d.day)}
										<tr><th>{d.day}</th><td>{d.submitted}</td><td>{d.decided}</td></tr>
									{:else}
										<tr><td colspan="3">Nothing in the last 30 days.</td></tr>
									{/each}
								</tbody>
							</table>
						</details>
					</section>
					{/if}

					{#if an.signupsOverTime.length > 1}
						{@render runningTotal(an.signupsOverTime, 'Sign-ups over time', 'signed up', 'Everyone who has signed in with Hack Club Auth, counted on the day they first signed in. Test accounts are left out.')}
					{/if}
					{#if an.projectsOverTime.length > 1}
						{@render runningTotal(an.projectsOverTime, 'Hackatime projects connected', 'connected', "Projects people have added as what they're working on, counted on the day they added them. Ones later removed aren't counted.")}
					{/if}

					<section class="panel an-card">
						<p class="section-label">Review speed</p>
						<div class="stat-grid">
							<div class="s"><span class="s-n">{an.speed.waiting}</span><span class="s-k">waiting now</span></div>
							<div class="s"><span class="s-n">{an.speed.oldestWaitingHours === null ? '–' : fmtWait(an.speed.oldestWaitingHours)}</span><span class="s-k">oldest has waited</span></div>
							<div class="s"><span class="s-n">{an.speed.medianHours === null ? '–' : fmtWait(an.speed.medianHours)}</span><span class="s-k">typical wait for a decision<br /><em>median{an.speed.averageHours !== null ? `, average ${fmtWait(an.speed.averageHours)}` : ''}</em></span></div>
							<div class="s"><span class="s-n">{an.speed.decidedThisWeek}<small> / {an.speed.submittedThisWeek}</small></span><span class="s-k">decided / submitted<br /><em>last 7 days</em></span></div>
						</div>
						{#if an.speed.reviewers.length}
							<p class="an-sub">Decisions by reviewer:
								{#each an.speed.reviewers as r, i (r.id)}<strong>{r.name}</strong> {r.n}{i < an.speed.reviewers.length - 1 ? ' · ' : ''}{/each}
							</p>
						{/if}
					</section>

					<section class="panel an-card">
						<p class="section-label">Hours</p>
						<div class="stat-grid">
							<div class="s"><span class="s-n">{an.hours.approvedHours}h</span><span class="s-k">approved<br /><em>from {an.hours.trackedOnApproved}h tracked on those projects</em></span></div>
							<div class="s"><span class="s-n">{an.hours.cutPercent === null ? '–' : `${an.hours.cutPercent}%`}</span><span class="s-k">cut on review<br /><em>tracked hours not approved</em></span></div>
							<div class="s"><span class="s-n">{an.hours.approved}<small> / {an.hours.approved + an.hours.changes + an.hours.rejected}</small></span><span class="s-k">decisions approved<br /><em>{an.hours.changes} needs changes · {an.hours.rejected} rejected</em></span></div>
						</div>
						<table class="tracks-table">
							<thead><tr><th></th><th>Submissions</th><th>Approved</th><th>Hours approved</th></tr></thead>
							<tbody>
								<tr><th>Software</th><td>{an.hours.software.submissions}</td><td>{an.hours.software.approved}</td><td>{an.hours.software.hours}h</td></tr>
								<tr><th>Hardware</th><td>{an.hours.hardware.submissions}</td><td>{an.hours.hardware.approved}</td><td>{an.hours.hardware.hours}h</td></tr>
							</tbody>
						</table>
					</section>
					<section class="panel an-card">
						<p class="section-label">Where people are from</p>
						{#if an.countries.length}
							{@const top = an.countries[0].n}
							<ol class="funnel countries">
								{#each an.countries.slice(0, 12) as c (c.country)}
									<li title="{c.country}: {c.n} {c.n === 1 ? 'person' : 'people'}">
										<span class="f-step">{c.country}</span>
										<span class="f-track"><span class="f-bar" style="width:{(c.n / top) * 100}%"></span></span>
										<span class="f-n">{c.n}</span>
									</li>
								{/each}
							</ol>
							<p class="an-sub">From the country on each person's latest submission · {an.countriesKnown} known</p>
						{:else}
							<p class="an-sub">No countries yet.</p>
						{/if}
					</section>
				</div>
			{:else}
				<p class="hint">Couldn't load analytics just now.</p>
			{/if}
		{/await}

		<section class="panel trips-panel">
			<div class="tl-head">
				<p class="section-label">Getting people to Galway</p>
				<form method="POST" action="?/findAirports" use:enhance={() => { findingAirports = true; return async ({ update }) => { await update(); findingAirports = false; }; }} class="find-form">
					<button class="text-btn" type="submit" disabled={findingAirports}>{findingAirports ? 'Finding…' : 'Find missing airports'}</button>
					<button class="text-btn" type="submit" name="all" value="yes" disabled={findingAirports}>Redo all</button>
				</form>
			</div>
			{#if form && 'airports' in form && form.airports}
				{@const found = form.airports as { found: number; missed: number }}
				<p class="hint">Found {found.found} airport{found.found === 1 ? '' : 's'}{found.missed ? `, couldn't place ${found.missed}` : ''}.</p>
			{/if}
			{#if data.travel.people}
				<div class="trip-totals">
					<div><span class="lt-n">{data.travel.people}</span><span class="lt-k">people with a home airport</span></div>
					<div><span class="lt-n">${data.travel.total.toLocaleString()}</span><span class="lt-k">est. flights + visas for all of them</span></div>
					<div><span class="lt-n">${Math.round(data.travel.total / data.travel.people).toLocaleString()}</span><span class="lt-k">average per person</span></div>
					<div><span class="lt-n">{data.travel.countries.length}</span><span class="lt-k">countries</span></div>
				</div>
				<div class="table-scroll">
					<table class="tracks-table trips">
						<thead><tr><th>Country</th><th>People</th><th>Flying from</th><th>Avg. flight</th><th>Visa</th><th>All of them</th></tr></thead>
						<tbody>
							{#each data.travel.countries as c (c.country)}
								<tr>
									<th>{c.country}</th>
									<td>{c.people}</td>
									<td class="airports">
										{#each c.airports as a, i (a.code)}<a href={skyscannerUrl(a.code)} target="_blank" rel="noopener noreferrer">{a.code}</a>{a.n > 1 ? ` ×${a.n}` : ''}{i < c.airports.length - 1 ? ', ' : ''}{/each}
									</td>
									<td>{c.avgFlight ? `$${c.avgFlight}` : 'no flight'}</td>
									<td>{c.visa === null ? 'check' : c.visa ? `$${c.visa}` : 'none'}</td>
									<td class="strong">${c.total.toLocaleString()}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="an-sub">
					Each person's departure is the nearest international airport to the city on their submission (only the airport is kept, not the address).
					Fares are estimated from distance; click an airport for real prices on Skyscanner.
					{#if data.travel.visaUnknown}{data.travel.visaUnknown} {data.travel.visaUnknown === 1 ? 'person needs' : 'people need'} their visa checked.{/if}
				</p>
			{:else}
				<p class="an-sub">No home airports yet. Press "Find missing airports" to work them out from submissions.</p>
			{/if}
		</section>

		<section class="block pay-block">
			<div class="b-head"><p class="section-label">Visa ready: {data.visaReady.length} with {data.visaHours}h+ approved</p></div>
			{#if data.visaReady.length}
				<div class="table-wrap">
					<table class="builders">
						<thead><tr><th>Builder</th><th>Approved</th><th>Country</th><th>Visa</th><th>Visa claim</th></tr></thead>
						<tbody>
							{#each data.visaReady as v (v.id)}
								<tr>
									<td><span class="b-name">{v.name}</span>{#if v.email}<span class="b-sub">{v.email}</span>{/if}</td>
									<td>{v.approved}h</td>
									<td>{v.country ?? '—'}</td>
									<td>{v.visa === null ? 'check' : v.visa ? `$${v.visa}` : 'none needed'}</td>
									<td>{v.claim ? `${v.claim.status[0].toUpperCase()}${v.claim.status.slice(1)} ($${Number(v.claim.usd).toFixed(2)})` : 'Not claimed'}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p class="b-sub">Nobody has {data.visaHours} approved hours yet.</p>
			{/if}
		</section>

		<section class="block pay-block">
			<div class="b-head"><p class="section-label">Budget</p></div>
			<div class="table-wrap budget-wrap">
				<table class="builders budget">
					<thead><tr><th></th><th>Hours</th><th>Given out</th><th>Kept</th></tr></thead>
					<tbody>
						<tr><td>Approved build hours × $8.50</td><td>{data.budget.approvedHours}h</td><td></td><td><strong>${data.budget.grossUsd.toFixed(2)}</strong> budget</td></tr>
						<tr><td>Spent in the shop <span class="b-sub">(item value, ~$5/h)</span></td><td>{data.budget.shop.hours}h</td><td>${data.budget.shop.usd.toFixed(2)}</td><td>${data.budget.shop.keptUsd.toFixed(2)}</td></tr>
						<tr><td>Everything else, for travel <span class="b-sub">($8/h)</span></td><td>{data.budget.travel.hours}h</td><td>${data.budget.travel.usd.toFixed(2)}</td><td>${data.budget.travel.keptUsd.toFixed(2)}</td></tr>
						<tr><td>Reviewer pay</td><td></td><td>${data.budget.reviewerUsd.toFixed(2)}</td><td>−${data.budget.reviewerUsd.toFixed(2)}</td></tr>
						<tr><td>Referral rewards</td><td></td><td>${data.budget.referralUsd.toFixed(2)}</td><td>−${data.budget.referralUsd.toFixed(2)}</td></tr>
					</tbody>
					<tfoot>
						<tr class="pay-total">
							<td>Total</td><td></td>
							<td>${data.budget.givenUsd.toFixed(2)} <span class="b-sub">{data.budget.givenPct}% given out</span></td>
							<td class:neg={data.budget.keptUsd < 0}><strong>${data.budget.keptUsd.toFixed(2)}</strong> <span class="b-sub">{data.budget.keptPct}% kept</span></td>
						</tr>
					</tfoot>
				</table>
			</div>

		</section>

		<section class="block pay-block">
			<div class="b-head"><p class="section-label">Reviewers</p></div>
			<form class="add-reviewer" method="POST" action="?/addReviewer" use:enhance>
				<input name="email" type="email" required placeholder="Email they sign in with" aria-label="Reviewer's email" />
				<select name="review_pay" aria-label="How they're paid">
					<option value="hours">Paid in hours</option>
					<option value="cash">Paid in cash</option>
				</select>
				<label class="check-opt"><input type="checkbox" name="needs_check" /> I check their approvals</label>
				<button class="btn" type="submit">Add reviewer</button>
			</form>
			{#if form && 'reviewerMessage' in form && form.reviewerMessage}
				<p class="error">{form.reviewerMessage}</p>
			{:else if form && 'reviewerAdded' in form && form.reviewerAdded}
				<p class="b-sub">{form.reviewerAdded} can review now.</p>
			{/if}
			{#if data.reviewers.length}
				<ul class="reviewer-list">
					{#each data.reviewers as r (r.id)}
						<li>
							<span class="b-name">{r.display_name ?? r.email}</span>
							<span class="b-sub">{r.email}</span>
							<form method="POST" action="?/setReviewerPay" use:enhance>
								<input type="hidden" name="user_id" value={r.id} />
								<input type="hidden" name="review_pay" value={r.review_pay === 'cash' ? 'hours' : 'cash'} />
								<span class="b-sub">Paid in {r.review_pay === 'cash' ? 'cash' : 'hours'}</span>
								<button class="text-btn" type="submit">Switch to {r.review_pay === 'cash' ? 'hours' : 'cash'}</button>
							</form>
							<form method="POST" action="?/setReviewerCheck" use:enhance>
								<input type="hidden" name="user_id" value={r.id} />
								<input type="hidden" name="on" value={r.needsCheck ? 'no' : 'yes'} />
								<button class="check-toggle" class:on={r.needsCheck} type="submit" aria-pressed={r.needsCheck}>
									<span class="tick-box" aria-hidden="true">{r.needsCheck ? '✓' : ''}</span>
									{r.needsCheck ? 'You check their approvals' : 'Approvals go straight to Hack Club'}
								</button>
							</form>
							<form method="POST" action="?/removeReviewer" use:enhance>
								<input type="hidden" name="user_id" value={r.id} />
								<button class="text-btn" type="submit">Remove</button>
							</form>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="empty">No reviewers yet.</p>
			{/if}
		</section>

		<section class="block pay-block">
			<div class="b-head"><p class="section-label">Reviewer pay</p></div>
			{#if data.reviewerPay.length}
				<div class="table-wrap">
					<table class="builders">
						<thead><tr><th>Reviewer</th><th>Hours approved</th><th>Budget generated</th><th>Paid in</th><th>Reviews paid</th><th>Credited as hours</th><th>Cash earned</th><th>You owe</th><th></th></tr></thead>
						<tbody>
							{#each data.reviewerPay as r (r.id)}
								<tr>
									<td><span class="b-name">{r.name}</span></td>
									<td>{r.approvedHours}h</td>
									<td>${r.budgetUsd.toFixed(2)}</td>
									<td>{r.pay === 'cash' ? 'Cash' : 'Hours'}</td>
									<td>{r.reviews}</td>
									<td>{r.hours ? `${r.hours}h ($${r.hoursUsd.toFixed(2)})` : '—'}</td>
									<td>{r.cashEarnedUsd ? `$${r.cashEarnedUsd.toFixed(2)}` : '—'}{#if r.cashPaidUsd}<span class="b-sub">${r.cashPaidUsd.toFixed(2)} paid</span>{/if}</td>
									<td><strong class:owed={r.owedUsd > 0}>${r.owedUsd.toFixed(2)}</strong></td>
									<td class="act">
										{#if r.owedUsd > 0}
											<form method="POST" action="?/payReviewer" use:enhance>
												<input type="hidden" name="user_id" value={r.id} />
												<button class="text-btn" type="submit">Mark ${r.owedUsd.toFixed(2)} paid</button>
											</form>
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
						<tfoot>
							<tr class="pay-total">
								<td><span class="b-name">Total</span></td>
								<td>{Math.round(data.reviewerPay.reduce((t, r) => t + r.approvedHours, 0) * 100) / 100}h</td>
								<td><strong>${data.reviewerPay.reduce((t, r) => t + r.budgetUsd, 0).toFixed(2)}</strong></td>
								<td></td>
								<td>{data.reviewerPay.reduce((t, r) => t + r.reviews, 0)}</td>
								<td>${data.reviewerPay.reduce((t, r) => t + r.hoursUsd, 0).toFixed(2)}</td>
								<td>${data.reviewerPay.reduce((t, r) => t + r.cashEarnedUsd, 0).toFixed(2)}</td>
								<td><strong>${data.reviewerPay.reduce((t, r) => t + r.owedUsd, 0).toFixed(2)}</strong></td>
								<td></td>
							</tr>
						</tfoot>
					</table>
				</div>
				<p class="b-sub pay-note">
					Budget generated is the approved hours they signed off × $8.50. ${data.reviewRates.approve.toFixed(2)} per submission a non-admin reviewer approves, ${data.reviewRates.sendBack.toFixed(2)} per one they send back or reject. Hours reviewers get it as Expedition hours automatically; cash reviewers are owed it until you mark it paid.
					Total owed: <strong>${data.reviewerPay.reduce((t, r) => t + r.owedUsd, 0).toFixed(2)}</strong>
				</p>
			{:else}
				<p class="empty">No reviewers yet.</p>
			{/if}
		</section>

		<section class="ledger">
			<div class="b-head">
				<p class="section-label">Banned</p>
			</div>
			<p class="b-sub pay-note">
				Banning blocks their participant account. They can be unbanned, and nothing of theirs is deleted. Admins and reviewers can’t be banned.
			</p>
			<form class="add-reviewer" method="POST" action="?/banByEmail" use:enhance>
				<input name="email" type="email" required placeholder="Email they sign in with" aria-label="Participant email" />
				<input name="reason" type="text" required maxlength="500" placeholder="Reason" aria-label="Ban reason" />
				<button class="btn" type="submit">Ban</button>
			</form>
			{#if form && 'banMessage' in form && form.banMessage}
				<p class="error">{form.banMessage}</p>
			{:else if form && 'bannedName' in form && form.bannedName}
				<p class="b-sub">{form.bannedName} is banned.</p>
			{/if}
			{#if data.bannedPeople.length}
				<div class="table-wrap">
					<table class="builders">
						<thead>
							<tr>
								<th>Person</th>
								<th>Reason</th>
								<th>Banned</th>
								<th></th>
							</tr>
						</thead>
						<tbody>
							{#each data.bannedPeople as p (p.id)}
								<tr>
									<td>
										<span class="b-name">{p.name}</span>
										{#if p.email}<a class="b-email" href="mailto:{p.email}">{p.email}</a>{:else}<span class="b-email muted">no email</span>{/if}
									</td>
									<td>{p.reason || '—'}</td>
									<td>{p.bannedAt ? new Date(p.bannedAt).toLocaleString('en-IE', { dateStyle: 'medium', timeStyle: 'short' }) : '—'}</td>
									<td class="act">
										<form method="POST" action="?/unban" use:enhance>
											<input type="hidden" name="user_id" value={p.id} />
											<button class="text-btn" type="submit">Unban</button>
										</form>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p class="empty">Nobody is banned.</p>
			{/if}
		</section>

		<section class="ledger">
			<div class="b-head">
				<p class="section-label">Progress to Galway</p>
			</div>

			<div class="ledger-totals">
				<div><span class="lt-n">{data.builders.length}</span><span class="lt-k">people tracked</span></div>
				<div><span class="lt-n">{qualified}</span><span class="lt-k">qualify for travel now</span></div>
				<div><span class="lt-n">{close}</span><span class="lt-k">within 10 hours</span></div>
				<div><span class="lt-n">{round(sum('approved'))}h</span><span class="lt-k">approved in total</span></div>
				<div><span class="lt-n">${round(sum('travel') * TRAVEL_RATE)}</span><span class="lt-k">banked for travel ({round(sum('travel'))}h)</span></div>
				<p class="ledger-legend">
					To qualify they need approved hours worth half their flight at ${TRAVEL_RATE}/h, so a flight over ${TRAVEL_CAP_HOURS * TRAVEL_RATE * 2} needs the full {TRAVEL_CAP_HOURS}h (the most anyone needs).
					Flights are estimates from their home airport; anyone without one is counted against {TRAVEL_CAP_HOURS}h.
				</p>
			</div>

			{#if data.builders.length}
				<div class="table-wrap">
					<table class="builders">
						<thead>
							<tr>
								<th>Builder</th>
								<th>Balance</th>
								<th>Flight</th>
								<th class="split-col">Towards qualifying</th>
								<th></th>
							</tr>
						</thead>
						<tbody>
							{#each data.builders as u (u.id)}
								{@const pct = Math.min(100, (u.approved / u.target) * 100)}
								<tr class:done={u.remaining === 0}>
									<td>
										<span class="b-name">{u.name}</span>
										{#if u.email}<a class="b-email" href="mailto:{u.email}">{u.email}</a>{:else}<span class="b-email muted">no email</span>{/if}
									</td>
									<td>
										<span class="strong">{u.approved}h approved</span>
										<span class="b-sub">{u.available}h unspent{u.rewards ? ` · ${u.rewards}h on rewards` : ''}</span>
										{#if u.cantCome}<span class="b-sub cant-come">Can't come: {u.cantCome}</span>{/if}
										{#if u.travel > 0}
											<span class="b-sub">{u.travel}h banked = ${(u.travel * TRAVEL_RATE).toFixed(0)}{u.travelLocked ? ' · locked' : ''}</span>
										{/if}
									</td>
									<td>
										{#if u.trip}
											{#if u.trip.flight}
												<span class="strong">${u.trip.flight}</span>
												<span class="b-sub">
													from <a href={u.trip.skyscanner} target="_blank" rel="noopener noreferrer" title={u.trip.airportName}>{u.trip.airport} ↗</a>
													{u.trip.visa === null ? '· visa: check' : u.trip.visa ? `· +$${u.trip.visa} visa` : ''}
												</span>
											{:else}
												<span class="b-sub">No flight needed</span>
											{/if}
										{:else}
											<span class="muted">unknown</span>
										{/if}
									</td>
									<td class="split-col">
										<span class="q-line">
											{#if u.remaining === 0}
												<strong class="q-done">Qualifies ✓</strong>
											{:else}
												<strong>{u.remaining}h to go</strong>
											{/if}
											<span class="muted">{u.approved} / {u.target}h{u.target === TRAVEL_CAP_HOURS && u.targetKnown ? ' (max)' : ''}{u.targetKnown ? '' : ' (assumed)'}</span>
										</span>
										<span class="q-bar" role="img" aria-label="{Math.round(pct)}% of the way">
											<span class="q-fill" class:full={u.remaining === 0} style="width:{pct}%"></span>
										</span>
									</td>
									<td class="act">
										{#if u.travel > 0 || u.travelLocked}
											<form method="POST" action="?/travelLock" use:enhance class="lock">
												<input type="hidden" name="user_id" value={u.id} />
												<input type="hidden" name="locked" value={u.travelLocked ? 'no' : 'yes'} />
												<button class="text-btn" type="submit">{u.travelLocked ? 'Unlock fund' : 'Lock fund'}</button>
											</form>
										{/if}
										<form method="POST" action="?/cantCome" use:enhance class="lock">
											<input type="hidden" name="user_id" value={u.id} />
											{#if u.cantCome}
												<button class="text-btn" type="submit">They can come</button>
											{:else}
												<input type="hidden" name="reason" value="Visa refused" />
												<button
													class="text-btn"
													type="submit"
													onclick={(e) => {
														const why = prompt(`Why can't ${u.name} come?`, 'Visa refused');
														if (!why) e.preventDefault();
														else (e.currentTarget.form!.elements.namedItem('reason') as HTMLInputElement).value = why;
													}}>Can't come</button>
											{/if}
										</form>
										{#if u.canBan}
											{#if banningFor === u.id}
												<form
													method="POST"
													action="?/ban"
													class="grant-form"
													use:enhance={() =>
														async ({ update }) => {
															await update();
															banningFor = null;
														}}>
													<input type="hidden" name="user_id" value={u.id} />
													<input name="reason" type="text" maxlength="500" required placeholder="Reason for the ban" aria-label="Ban reason for {u.name}" />
													<button class="btn btn-outline ban-btn" type="submit">Ban</button>
													<button type="button" class="link-action" onclick={() => (banningFor = null)}>Cancel</button>
												</form>
											{:else}
												<button type="button" class="text-btn ban-btn" onclick={() => (banningFor = u.id)}>Ban</button>
											{/if}
										{/if}
										{#if grantingFor === u.id}
											<form
												method="POST"
												action="?/grant"
												class="grant-form"
												use:enhance={() => async ({ update }) => {
													await update();
													grantingFor = null;
												}}>
												<input type="hidden" name="user_id" value={u.id} />
												<select name="type" required>
													<option value="manual_adjustment">Correction (+/-)</option>
													<option value="reward_claimed">Reward given (deduct)</option>
												</select>
												<input name="amount" type="number" step="0.25" placeholder="Hours" required style="width:6rem" />
												<input name="note" type="text" maxlength="500" placeholder="Note (optional)" />
												<button class="btn btn-outline" type="submit">Save</button>
												<button type="button" class="link-action" onclick={() => (grantingFor = null)}>Cancel</button>
											</form>
											{#if form && 'message' in form && form.message}<p class="hint error">{form.message}</p>{/if}
										{:else}
											<button type="button" class="text-btn" onclick={() => (grantingFor = u.id)}>Adjust</button>
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p class="empty">Nobody has approved hours yet.</p>
			{/if}
		</section>
	</div>
</main>
<Footer />

<style>
	.analytics {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
		gap: 1.2rem;
		margin-bottom: 2.5rem;
	}
	.analytics-loading {
		margin-bottom: 2.5rem;
	}
	.an-card {
		border: 2px solid var(--rule-strong);
	}
	.an-card:first-child {
		grid-column: 1 / -1;
	}
	.an-card.wide {
		grid-column: 1 / -1;
	}
	.tl-head {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.5rem 1.5rem;
	}
	.legend {
		display: flex;
		gap: 1.2rem;
		font-size: 0.85rem;
		color: var(--slate);
	}
	.legend strong {
		color: var(--navy);
	}
	.sw {
		display: inline-block;
		width: 12px;
		height: 12px;
		margin-right: 0.4rem;
		border-radius: 2px;
		vertical-align: -1px;
	}
	.sw.sub,
	.bar.sub {
		background: #338eda;
		fill: #338eda;
	}
	.sw.dec,
	.bar.dec {
		background: #2f9e57;
		fill: #2f9e57;
	}
	.timeline {
		display: block;
		width: 100%;
		height: auto;
		margin-top: 0.8rem;
	}
	.timeline .grid {
		stroke: var(--rule);
		stroke-width: 1;
	}
	.timeline .base {
		stroke: var(--rule-strong);
		stroke-width: 1;
	}
	.timeline .axis {
		font-size: 11px;
		fill: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.timeline .line {
		fill: none;
		stroke: #338eda;
		stroke-width: 2;
		stroke-linejoin: round;
	}
	.timeline .area {
		fill: #338eda;
		opacity: 0.12;
	}
	.timeline .end {
		fill: #338eda;
		stroke: var(--white);
		stroke-width: 2;
	}
	.timeline .end-label {
		font-size: 12px;
		font-weight: 800;
		fill: var(--navy);
	}
	.timeline .dot {
		fill: #338eda;
		opacity: 0;
	}
	.timeline .day:hover .dot {
		opacity: 1;
	}
	.timeline .hit {
		fill: transparent;
	}
	.timeline .day:hover .hit {
		fill: var(--paper);
	}
	.mini {
		margin-top: 0.9rem;
	}
	.mini-label {
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--navy);
		margin-bottom: 0.25rem;
	}
	.mini-chart {
		display: block;
		width: 100%;
		height: 60px;
		border-bottom: 1px solid var(--rule-strong);
	}
	.mini-chart .hit {
		fill: transparent;
	}
	.mini-chart g:hover .hit {
		fill: var(--paper);
	}
	.mini-axis {
		display: flex;
		justify-content: space-between;
		margin-top: 0.25rem;
		font-size: 0.75rem;
		color: var(--muted);
	}
	.tl-table {
		margin-top: 0.6rem;
		font-size: 0.85rem;
	}
	.tl-table summary {
		cursor: pointer;
		color: var(--slate);
		font-weight: 700;
	}
	.funnel.countries li {
		grid-template-columns: 9rem minmax(0, 1fr) 2.5rem;
	}
	.funnel {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.55rem;
	}
	.funnel li {
		display: grid;
		grid-template-columns: 11rem minmax(0, 1fr) 3.5rem 12rem;
		align-items: center;
		gap: 0.8rem;
		font-size: 0.9rem;
	}
	.f-step {
		font-weight: 700;
		color: var(--navy);
	}
	.f-track {
		height: 14px;
		background: var(--paper);
	}
	.f-bar {
		display: block;
		height: 100%;
		background: var(--navy-soft);
		border-radius: 0 4px 4px 0;
	}
	.funnel li:hover .f-bar {
		background: var(--navy);
	}
	.f-n {
		text-align: right;
		font-weight: 800;
		color: var(--navy);
		font-variant-numeric: tabular-nums;
	}
	.f-pct {
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--slate);
	}
	.f-pct em {
		font-style: normal;
		font-weight: 500;
		color: var(--muted);
	}
	.s-n small {
		font-size: 0.55em;
		color: var(--muted);
	}
	.an-sub {
		margin-top: 1rem;
		font-size: 0.88rem;
		color: var(--slate);
	}
	.tracks-table {
		width: 100%;
		margin-top: 1.1rem;
		border-collapse: collapse;
		font-size: 0.88rem;
	}
	.tracks-table th,
	.tracks-table td {
		padding: 0.4rem 0.5rem;
		border-top: 1px solid var(--rule);
		text-align: right;
	}
	.tracks-table thead th {
		border-top: 0;
		font-size: 0.72rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
	}
	.tracks-table tbody th {
		text-align: left;
		color: var(--navy);
	}
	@media (max-width: 700px) {
		.funnel li {
			grid-template-columns: 1fr auto;
		}
		.f-track {
			grid-column: 1 / -1;
			grid-row: 2;
		}
		.f-pct {
			grid-column: 1 / -1;
		}
	}
	.pay-block {
		margin-bottom: 2.5rem;
	}
	.add-reviewer {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-bottom: 0.8rem;
	}
	.add-reviewer input {
		flex: 1;
		min-width: 0;
		max-width: 22rem;
		padding: 0.45rem 0.6rem;
		border: 1.5px solid var(--navy);
		font: inherit;
	}
	.add-reviewer select {
		padding: 0.45rem 0.6rem;
		border: 1.5px solid var(--navy);
		font: inherit;
		background: transparent;
	}
	.reviewer-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.reviewer-list li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.3rem 0.8rem;
		padding: 0.4rem 0;
		border-bottom: 1px solid var(--paper-soft);
	}
	.reviewer-list form:last-child {
		margin-left: auto;
	}
	.check-opt {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}
	.check-toggle {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0;
		border: 0;
		background: none;
		font: inherit;
		cursor: pointer;
	}
	.check-toggle.on {
		color: #8a5a00;
		font-weight: 600;
	}
	.tick-box {
		display: inline-grid;
		place-items: center;
		width: 1.1rem;
		height: 1.1rem;
		border: 2px solid currentColor;
		font-weight: 700;
		line-height: 1;
	}
	.pay-note {
		margin-top: 0.6rem;
	}
	.budget-wrap {
		max-width: 820px;
	}
	.budget td:nth-child(n + 2),
	.budget th:nth-child(n + 2) {
		text-align: right;
		white-space: nowrap;
	}
	.budget td.neg strong {
		color: #9b1c1c;
	}
	.pay-total td {
		border-top: 2px solid var(--navy);
		font-weight: 700;
		color: var(--navy);
	}
	strong.owed {
		color: #a34a00;
	}
	.ledger {
		margin-top: 1rem;
	}
	.trips-panel {
		margin-bottom: 2.5rem;
		border: 2px solid var(--rule-strong);
	}
	.find-form {
		display: flex;
		gap: 1rem;
	}
	.trips td.airports {
		text-align: left;
	}
	.trips-panel .tracks-table thead th:nth-child(3) {
		text-align: left;
	}
	.trip-totals {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
		gap: 0.8rem 1.5rem;
		margin-bottom: 1rem;
	}
	.trip-totals div {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.table-scroll {
		overflow-x: auto;
	}
	.trips a {
		font-weight: 700;
		color: var(--blue-dark);
		white-space: nowrap;
	}
	.trips thead th:first-child {
		text-align: left;
	}
	.ledger-totals {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 0.8rem 1.5rem;
		margin-bottom: 1rem;
		padding: 1rem 1.2rem;
		background: var(--white);
		border: 2px solid var(--rule-strong);
	}
	.ledger-legend {
		grid-column: 1 / -1;
		padding-top: 0.7rem;
		border-top: 1px solid var(--rule);
	}
	.ledger-totals div {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.lt-n {
		font-size: 1.5rem;
		font-weight: 800;
		color: var(--navy);
		line-height: 1;
	}
	.lt-k {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--muted);
	}
	.sw.travel,
	.seg.travel {
		background: #338eda;
	}
	.sw.rewards,
	.seg.rewards {
		background: #2f9e57;
	}
	.sw.unspent,
	.seg.unspent {
		background: #c9d3dc;
	}
	.builders tr.done td {
		background: #eef8f1;
	}
	.b-sub a {
		color: var(--blue-dark);
		font-weight: 700;
	}
	.q-line {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.2rem 0.6rem;
	}
	.q-line strong {
		color: var(--navy);
	}
	.q-done {
		color: #2f7a46 !important;
	}
	.q-bar {
		display: block;
		height: 10px;
		margin-top: 0.35rem;
		background: #e3e9ef;
		border-radius: 2px;
		overflow: hidden;
	}
	.q-fill {
		display: block;
		height: 100%;
		background: #338eda;
		border-radius: 2px;
	}
	.q-fill.full {
		background: #2f9e57;
	}
	.split-col {
		min-width: 220px;
	}
	.split {
		display: flex;
		gap: 2px;
		height: 12px;
		margin-top: 0.3rem;
		background: var(--white);
	}
	.seg {
		display: block;
		min-width: 4px;
		border-radius: 2px;
	}
	.split-text {
		display: flex;
		flex-wrap: wrap;
		gap: 0 0.8rem;
		margin-top: 0.35rem;
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--slate);
	}
	.b-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.5rem 1.5rem;
		flex-wrap: wrap;
		margin-bottom: 0.6rem;
	}
	.table-wrap {
		overflow-x: auto;
		background: var(--white);
		border: 3px solid var(--navy);
	}
	table.builders {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.92rem;
	}
	.builders th {
		padding: 0.65rem 0.9rem;
		background: var(--navy);
		color: var(--white);
		text-align: left;
		font-size: 0.75rem;
		font-weight: 800;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		white-space: nowrap;
	}
	.builders td {
		padding: 0.65rem 0.9rem;
		border-top: 1px solid var(--rule);
		vertical-align: top;
	}
	.builders tbody tr:nth-child(even) td {
		background: #f7f9fb;
	}
	.strong {
		font-weight: 800;
		color: var(--navy);
	}
	.b-name {
		display: block;
		font-weight: 700;
		color: var(--navy);
	}
	.b-email,
	.b-sub {
		display: block;
		font-size: 0.8rem;
		color: var(--muted);
	}
	.b-email {
		color: var(--blue-dark);
	}
	.muted {
		color: var(--muted);
	}
	.cant-come {
		color: #c81e1e;
		font-weight: 700;
	}
	.ban-btn {
		color: #c81e1e;
	}
	.lock {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.3rem;
	}
	.locked {
		font-size: 0.72rem;
		font-weight: 800;
		text-transform: uppercase;
		color: var(--orange-dark);
	}
	.act {
		white-space: nowrap;
	}
	.stats {
		margin-bottom: 2.5rem;
		border: 3px solid var(--navy);
	}
	.stats-head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 1rem;
	}
	.stat-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 1rem 1.5rem;
	}
	.stat-grid.small {
		margin-top: 1.4rem;
		padding-top: 1.1rem;
		border-top: 2px solid var(--rule);
	}
	.s {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.s-n {
		font-size: clamp(1.8rem, 4vw, 2.6rem);
		font-weight: 800;
		letter-spacing: -0.03em;
		line-height: 1;
		color: var(--navy);
	}
	.small .s-n {
		font-size: 1.5rem;
	}
	.s-n.live {
		color: var(--green-dark);
	}
	.s-k {
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--muted);
	}
	.s-k em {
		font-style: normal;
		font-weight: 500;
	}
	.see-all {
		margin-top: 1rem;
	}
	.see-all a {
		font-weight: 700;
		color: var(--navy);
	}
	.working {
		margin-top: 1.2rem;
	}
	.working summary {
		cursor: pointer;
		font-weight: 700;
		color: var(--navy);
	}
	.working ul {
		list-style: none;
		margin: 0.7rem 0 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		max-height: 320px;
		overflow-y: auto;
	}
	.working li {
		display: grid;
		grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto;
		gap: 1rem;
		padding: 0.4rem 0;
		border-bottom: 1px solid var(--rule);
		font-size: 0.9rem;
	}
	.w-p {
		font-weight: 800;
		color: var(--navy);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.w-b,
	.w-t {
		color: var(--muted);
		font-weight: 600;
	}
	.text-btn {
		background: none;
		border: 0;
		padding: 0;
		font: inherit;
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--blue-dark);
		text-decoration: underline;
		cursor: pointer;
	}
	.grant-form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
		width: 100%;
		padding-top: 0.8rem;
		border-top: 1.5px solid var(--rule);
	}
	.grant-form select,
	.grant-form input[type='text'] {
		flex: 1 1 12rem;
	}
	.error {
		color: var(--red);
		width: 100%;
	}
</style>
