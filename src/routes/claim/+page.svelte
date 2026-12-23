<script lang="ts">
	import GrantAmount from '$lib/components/GrantAmount.svelte';
	import { money, GRANT_RATE, grants, grantRate } from '$lib/data';
	import '$lib/styles/app.css';
	import { enhance } from '$app/forms';
	import Footer from '$lib/components/Footer.svelte';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let claiming = $state<string | null>(null);
	// hours typed into each grant, starting at 1
	let hoursFor = $state<Record<string, number>>(Object.fromEntries(grants.map((g) => [g.key, 1])));
	let poolHours = $state(1);
	const available = $derived(Number(data.balance.hours_available));
	// quarter-hour steps, matching approved hours; never more than they hold
	const maxGrantHours = $derived(Math.min(200, Math.floor(available * 4 + 1e-9) / 4));
	const fmtH = (n: number) => `${n.toFixed(2).replace(/\.?0+$/, '')}h`;
	const grantUsd = (hours: number, rate: number) => Math.round(hours * rate * 100) / 100;

	$effect(() => {
		const cap = maxGrantHours;
		if (!(cap >= 0.25)) return;
		for (const g of grants) {
			if (g.hours) continue;
			const current = hoursFor[g.key];
			if (!Number.isFinite(current)) hoursFor[g.key] = Math.min(1, cap);
			else if (current > cap) hoursFor[g.key] = cap;
		}
	});

	const statusLabel: Record<string, string> = {
		requested: 'Requested',
		fulfilled: 'Sent',
		cancelled: 'Cancelled'
	};
</script>

<svelte:head><title>Spend your hours · Expedition</title></svelte:head>

<main class="app-page">
	<div class="wrap">
		<div class="app-head">
			<div>
				<h1 class="app-title">Spend your hours</h1>
				<p class="hint">Approved hours only. Tracked time doesn't count until it's reviewed.</p>
			</div>
		</div>

		<div class="stat-row" style="margin-bottom:1rem">
			<div class="stat-big green">
				<span class="n">{data.balance.hours_available}h</span>
				<span class="k">available to spend</span>
			</div>
			<div class="stat-big">
				<span class="n">{data.balance.hours_earned}h</span>
				<span class="k">approved all-time</span>
			</div>
			<div class="stat-big">
				<span class="n">{data.balance.hours_spent}h</span>
				<span class="k">already spent</span>
			</div>
			{#if Number(data.balance.hours_travel) > 0}
				<div class="stat-big">
					<span class="n">{data.balance.hours_travel}h</span>
					<span class="k">banked for Galway</span>
				</div>
			{/if}
		</div>
		{#if Number(data.balance.hours_travel) > 0}
			<p class="hint" style="margin-bottom:1.5rem">
				Hours banked for Galway can't be spent on gear. <a href="/dashboard#travel">Move them back</a> from your dashboard if you change your mind.
			</p>
		{/if}

		{#if data.challenge}
			{@const c = data.challenge}
			<div class="challenge" class:won={c.won}>
				<p class="section-label">Challenge</p>
				{#if c.won}
					<p><strong>You won {c.prize}.</strong> We'll ship them to you.</p>
				{:else if c.taken >= c.spots}
					<p>All {c.spots} spots are gone. Thanks to everyone who took part.</p>
				{:else}
					<p>
						<strong>The next {c.spots - c.taken} {c.spots - c.taken === 1 ? 'person' : 'people'} to spend {c.spend} hours in the shop get {c.prize}, shipped free.</strong>
						You've spent {Number(c.spent.toFixed(2))}h of {c.spend}h so far.
					</p>
				{/if}
			</div>
		{/if}

		{#if form?.success && 'pooled' in form}
			<p class="notice">
				You put {form.pooled}h towards {data.pool?.name ?? 'the challenge'}. Thanks!
				{#if form.wonChallenge && data.challenge}You also won {data.challenge.prize}, shipped free.{/if}
			</p>
		{:else if form?.success}
			<p class="notice">
				Claimed {form.claimed}. We'll be in touch about getting it to you.
				{#if form.wonChallenge && data.challenge}You also won {data.challenge.prize}, shipped free.{/if}
			</p>
		{:else if form?.message}
			<p class="notice error">{form.message}</p>
		{/if}

		<p class="section-label" style="margin-top:2rem">The drops</p>
		<div class="drops">
			{#each data.catalogue as d (d.key)}
				<div class="drop" class:locked={!d.affordable}>
					{#if d.image && d.imageBack}
						<a class="drop-pair" href="/claim/{d.key}" aria-label="{d.name}, front and back">
							<figure>
								<img src={d.image} alt="{d.name}, front" loading="lazy" />
								<figcaption>Front</figcaption>
							</figure>
							<figure>
								<img src={d.imageBack} alt="{d.name}, back" loading="lazy" />
								<figcaption>Back</figcaption>
							</figure>
						</a>
					{:else if d.image}
						<img class="drop-img" src={d.image} alt={d.name} loading="lazy" />
					{/if}
					<div class="drop-head">
						<span class="drop-hours">{d.hours}h</span>
						<span class="drop-value">{d.merch ? 'Shipped to you' : 'Grant'}</span>
					</div>
					<p class="drop-name">{#if d.imageBack}<a href="/claim/{d.key}">{d.name}</a>{:else}{d.name}{/if}</p>
					{#if d.extra}<p class="drop-extra">+ {d.extra}</p>{/if}
					{#if d.about}<p class="drop-extra">{d.about}</p>{/if}
					{#if !d.merch}<GrantAmount reveal="{money(d.value)} grant" />{/if}

					{#if d.claimed}
						<p class="drop-state">Claimed{d.claimed > 1 ? ` ×${d.claimed}` : ''}</p>
					{/if}
					{#if !d.affordable}
						<p class="drop-state">
							{(d.hours - Number(data.balance.hours_available)).toFixed(2).replace(/\.?0+$/, '')}h
							more needed{d.claimed ? ' for another' : ''}
						</p>
					{:else}
						<form
							method="POST"
							action="?/claim"
							use:enhance={() => {
								claiming = d.key;
								return async ({ update }) => {
									await update();
									claiming = null;
								};
							}}>
							<input type="hidden" name="reward_key" value={d.key} />
							<input
								name="note"
								type="text"
								maxlength="500"
								placeholder="Size, colour, anything we should know" />
							<button class="btn" type="submit" disabled={claiming === d.key}>
								{d.claimed ? 'Claim another' : 'Claim'} for {d.hours}h
							</button>
						</form>
					{/if}
				</div>
			{/each}
		</div>

		<p class="section-label" style="margin-top:2.5rem">Grants</p>
		<p class="hint" style="margin-bottom:1rem">You choose how much, at {money(GRANT_RATE)} an hour unless it says otherwise. Quarter hours are fine, and you can claim these more than once.</p>
		<div class="drops">
			{#each data.grants as g (g.key)}
				{@const need = g.hours ?? 0.25}
				{@const affordable = available >= need}
				<div class="drop" class:locked={!affordable}>
					{#if g.image}<img class="drop-img" src={g.image} alt={g.name} loading="lazy" />{/if}
					<div class="drop-head">
						<span class="drop-hours">{g.hours ? `${g.hours}h` : `${money(grantRate(g))}/h`}</span>
						<span class="drop-value">Grant</span>
					</div>
					<p class="drop-name">{g.name}</p>
					{#if g.value}<p class="drop-extra">Up to {money(g.value)} product budget</p>{/if}
					<p class="drop-extra">{g.blurb}</p>
					{#if g.claimed}<p class="drop-state">Claimed{g.claimed > 1 ? ` ×${g.claimed}` : ''}</p>{/if}
					{#if affordable}
						<form
							method="POST"
							action="?/claim"
							use:enhance={() => {
								claiming = g.key;
								return async ({ update }) => {
									await update();
									claiming = null;
								};
							}}>
							<input type="hidden" name="reward_key" value={g.key} />
							{#if !g.hours}
								<label class="grant-hours">
									Hours
									<input name="hours" type="number" min="0.25" step="0.25" max={maxGrantHours} bind:value={hoursFor[g.key]} required />
								</label>
								<p class="drop-extra">
									A {money(grantUsd(hoursFor[g.key] ?? 1, grantRate(g)))} grant.
									{#if maxGrantHours >= 0.25}
										<button type="button" class="use-all" onclick={() => (hoursFor[g.key] = maxGrantHours)}>use all {fmtH(maxGrantHours)}</button>
									{/if}
								</p>
								{#if g.needsNote}
									<input name="note" type="text" maxlength="500" placeholder="What you're building and what you need" required />
								{:else}
									<input name="note" type="text" maxlength="500" placeholder="What it's for (optional)" />
								{/if}
							{:else}
								<input name="note" type="text" maxlength="500" placeholder="Anything we should know (optional)" />
							{/if}
							<button class="btn" type="submit" disabled={claiming === g.key}>
								{g.claimed ? 'Claim another' : 'Claim'}{g.hours ? ` for ${g.hours}h` : ''}
							</button>
						</form>
					{:else}
						<p class="drop-state">{fmtH(need - available)} more needed{g.claimed ? ' for another' : ''}</p>
					{/if}
				</div>
			{/each}
		</div>

		{#if data.pool}
			{@const p = data.pool}
			{@const left = Math.max(0, p.goal - p.raised)}
			<p class="section-label" style="margin-top:2.5rem">Collective challenge</p>
			<div class="pool" class:won={left === 0}>
				<p class="drop-name">{p.name}</p>
				<p class="drop-extra">{p.blurb}</p>
				<div class="pool-bar" role="progressbar" aria-valuemin="0" aria-valuemax={p.goal} aria-valuenow={p.raised}>
					<span style="width:{Math.min(100, (p.raised / p.goal) * 100)}%"></span>
				</div>
				<p class="drop-head">
					<span class="drop-hours">{fmtH(p.raised)} of {p.goal}h</span>
					<span>{p.people} {p.people === 1 ? 'person' : 'people'}{p.mine ? `, ${fmtH(p.mine)} from you` : ''}</span>
				</p>
				{#if left === 0}
					<p class="drop-state">Done! It's happening.</p>
				{:else if available >= 1}
					<form
						method="POST"
						action="?/claim"
						use:enhance={() => {
							claiming = p.key;
							return async ({ update }) => {
								await update();
								claiming = null;
							};
						}}>
						<input type="hidden" name="reward_key" value={p.key} />
						<label class="grant-hours">
							Hours
							<input name="hours" type="number" min="1" step="1" max={Math.min(Math.floor(available), Math.ceil(left))} bind:value={poolHours} required />
						</label>
						<button class="btn" type="submit" disabled={claiming === p.key}>Put in {poolHours}h</button>
					</form>
					<p class="hint">Hours you put in are spent, and don't come back if it falls short.</p>
				{:else}
					<p class="drop-state">You need at least 1h available to chip in</p>
				{/if}
			</div>
		{/if}

		{#if data.claims.length}
			<p class="section-label" style="margin-top:2.5rem">Your claims</p>
			<div class="row-list">
				{#each data.claims as c (c.id)}
					<div class="row">
						<span class="row-title">{c.reward_name}</span>
						<span class="row-meta">
							{c.hours_cost}h &middot; {new Date(c.created_at).toLocaleDateString()}
						</span>
						<span class="row-meta">{statusLabel[c.status] ?? c.status}</span>
					</div>
				{/each}
			</div>
		{/if}

		<p style="margin-top:2.5rem"><a href="/dashboard">← Back to dashboard</a></p>
	</div>
</main>
<Footer />

<style>
	.pool {
		border: 1.5px solid var(--navy);
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.pool.won {
		background: var(--paper-soft);
	}
	.pool form {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 0.6rem;
	}
	.pool-bar {
		height: 0.75rem;
		border: 1.5px solid var(--navy);
	}
	.pool-bar span {
		display: block;
		height: 100%;
		background: var(--navy);
	}
	.drops {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
		gap: 1rem;
	}
	.drop {
		border: 1.5px solid var(--navy);
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	.drop.locked {
		opacity: 0.55;
	}
	.drop-img {
		height: 110px;
		width: 100%;
		object-fit: contain;
		margin-bottom: 0.4rem;
	}
	.drop-pair {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.45rem;
		margin-bottom: 0.35rem;
		color: inherit;
		text-decoration: none;
	}
	.drop-pair:focus-visible {
		outline: 3px solid var(--green);
		outline-offset: 2px;
	}
	.drop-pair figure {
		margin: 0;
	}
	.drop-pair img {
		height: 110px;
		width: 100%;
		object-fit: contain;
		background: var(--white);
	}
	.drop-pair figcaption {
		margin-top: 0.2rem;
		text-align: center;
		font-family: var(--font-mono);
		font-size: 0.68rem;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--muted);
	}
	.drop-name a {
		color: inherit;
		text-decoration: none;
	}
	.drop-name a:hover {
		color: var(--green-dark);
	}
	.drop-head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		font-family: var(--font-mono);
		font-size: 0.82rem;
		color: var(--muted);
	}
	.drop-hours {
		font-weight: 700;
		color: var(--navy);
	}
	.drop-name {
		font-weight: 800;
		line-height: 1.2;
	}
	.drop-extra {
		font-size: 0.85rem;
		color: var(--muted);
	}
	.drop-state {
		margin-top: auto;
		padding-top: 0.6rem;
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--muted);
	}
	.drop form {
		margin-top: auto;
		padding-top: 0.7rem;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.drop form input {
		font-size: 0.85rem;
		min-height: 38px;
	}
	.drop .btn {
		width: 100%;
	}
	.error {
		color: var(--red);
	}
	.challenge {
		margin: 0 0 1.5rem;
		padding: 0.9rem 1.1rem;
		border: 2px solid var(--navy);
		background: var(--white);
	}
	.challenge.won {
		border-color: var(--green);
	}
	.challenge p:last-child {
		margin: 0.3rem 0 0;
	}
	.grant-hours {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.85rem;
		font-weight: 700;
	}
	.grant-hours input {
		width: 5rem;
	}
	.use-all {
		margin-left: 0.35rem;
		padding: 0;
		border: 0;
		background: none;
		color: var(--green-dark);
		font: inherit;
		font-weight: 700;
		cursor: pointer;
		text-decoration: underline;
	}
</style>
