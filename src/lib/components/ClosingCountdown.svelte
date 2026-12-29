<script lang="ts">
	import { onMount } from 'svelte';
	import { FJORD_IT_URL, pad2, remainingUntil } from '$lib/closing';

	let {
		serverNow,
		compact = false
	}: {
		serverNow: number;
		compact?: boolean;
	} = $props();

	// First paint uses the request time so SSR and hydration match. The live
	// clock starts after mount, then ticks once a second.
	let nowMs = $state<number | null>(null);
	// Once the request time is past the deadline, stay closed even if the
	// visitor's own clock is behind. Before the deadline, tick on the client.
	const remaining = $derived(
		remainingUntil(serverNow).closed ? remainingUntil(serverNow) : remainingUntil(nowMs ?? serverNow)
	);

	onMount(() => {
		nowMs = Date.now();
		const id = setInterval(() => {
			nowMs = Date.now();
		}, 1000);
		return () => clearInterval(id);
	});

	const units = $derived([
		{ key: 'days', label: 'Days', value: remaining.days, pad: remaining.days < 100 },
		{ key: 'hours', label: 'Hours', value: remaining.hours, pad: true },
		{ key: 'minutes', label: 'Min', value: remaining.minutes, pad: true },
		{ key: 'seconds', label: 'Sec', value: remaining.seconds, pad: true }
	]);

	const compactLabel = $derived(
		remaining.closed
			? 'Expedition has closed'
			: `Closes in ${remaining.days}d ${pad2(remaining.hours)}h ${pad2(remaining.minutes)}m ${pad2(remaining.seconds)}s`
	);
</script>

{#if compact}
	<aside
		class="countdown compact"
		class:closed={remaining.closed}
		role="timer"
		aria-live="off"
		aria-label={remaining.closed
			? 'Expedition has closed'
			: `Expedition closes 1 January. ${remaining.days} days, ${remaining.hours} hours, ${remaining.minutes} minutes and ${remaining.seconds} seconds left.`}>
		<span class="holly" aria-hidden="true">
			<svg viewBox="0 0 28 20" width="22" height="16">
				<ellipse cx="9" cy="11" rx="7" ry="5" fill="#f8f3e7" transform="rotate(-28 9 11)" />
				<ellipse cx="19" cy="11" rx="7" ry="5" fill="#e9f0f4" transform="rotate(28 19 11)" />
				<circle cx="12.5" cy="8" r="2.1" fill="#ec3750" />
				<circle cx="16.2" cy="8.4" r="1.7" fill="#f1c40f" />
			</svg>
		</span>
		<p class="compact-copy">{compactLabel}</p>
		{#if remaining.closed}
			<a class="compact-fjord" href={FJORD_IT_URL} target="_blank" rel="noopener noreferrer">Fjord It</a>
		{:else}
			<span class="compact-when">1 January</span>
		{/if}
	</aside>
{:else}
	<section
		class="countdown"
		class:closed={remaining.closed}
		role="timer"
		aria-live="off"
		aria-label={remaining.closed
			? 'Expedition has closed'
			: `Expedition closes 1 January. ${remaining.days} days, ${remaining.hours} hours, ${remaining.minutes} minutes and ${remaining.seconds} seconds left.`}>
		<div class="twinkle" aria-hidden="true">
			<span></span><span></span><span></span>
		</div>

		<div class="ribbon">
			<span class="pine" aria-hidden="true">
				<svg viewBox="0 0 24 28" width="18" height="22">
					<polygon points="12,1 22,14 16,14 23,26 1,26 8,14 2,14" fill="#f8f3e7" />
					<rect x="10.5" y="25" width="3" height="3" fill="#cf6d24" />
				</svg>
			</span>
			<p class="kicker">{remaining.closed ? 'That’s a wrap' : 'Expedition closes'}</p>
			<p class="when">{remaining.closed ? 'Happy new year' : '1 January'}</p>
		</div>

		{#if remaining.closed}
			<p class="closed-copy">
				Thanks for sailing with us. Unfinished projects can continue on
				<a href={FJORD_IT_URL} target="_blank" rel="noopener noreferrer">Fjord It</a>.
			</p>
		{:else}
			<div class="units">
				<div class="snow" aria-hidden="true">
					<span></span><span></span><span></span><span></span>
					<span></span><span></span><span></span><span></span>
				</div>
				{#each units as unit (unit.key)}
					<div class="unit">
						<span class="value">{unit.pad ? pad2(unit.value) : unit.value}</span>
						<span class="label">{unit.label}</span>
					</div>
				{/each}
			</div>
		{/if}
	</section>
{/if}

<style>
	.countdown {
		position: relative;
		overflow: hidden;
		margin-top: 1.2rem;
		background: var(--white);
		border: 3px solid var(--navy);
		color: var(--navy);
	}

	.ribbon {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		padding: 0.7rem 1rem;
		background: var(--green-dark);
		color: var(--cream);
		border-bottom: 3px solid var(--navy);
	}
	.pine {
		display: grid;
		place-items: center;
		flex: none;
	}
	.kicker {
		font-weight: 800;
		letter-spacing: -0.01em;
		font-size: 1.05rem;
	}
	.when {
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: 0.78rem;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--cream);
	}

	.units {
		position: relative;
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 0;
	}
	.unit {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.2rem;
		padding: 0.95rem 0.4rem 0.85rem;
		border-right: 2px solid var(--rule);
	}
	.unit:last-child {
		border-right: 0;
	}
	.value {
		font-family: var(--font-mono);
		font-size: clamp(1.7rem, 5vw, 2.35rem);
		font-weight: 700;
		line-height: 1;
		letter-spacing: -0.04em;
		font-variant-numeric: tabular-nums;
		color: var(--navy);
	}
	.label {
		font-size: 0.72rem;
		font-weight: 800;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: var(--navy);
	}

	.closed-copy {
		padding: 1.05rem 1rem 1.15rem;
		font-weight: 700;
		color: var(--navy);
	}
	.closed-copy a {
		color: var(--navy);
		font-weight: 800;
		text-underline-offset: 3px;
	}

	.snow,
	.twinkle {
		position: absolute;
		pointer-events: none;
	}
	.snow {
		inset: 0;
		overflow: hidden;
	}
	.twinkle {
		inset: 0;
	}
	.snow span {
		position: absolute;
		top: -8px;
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--white);
		box-shadow: 0 0 0 1px rgba(23, 37, 63, 0.28);
		opacity: 0.9;
		animation: drift 9s linear infinite;
	}
	.snow span:nth-child(1) { left: 8%; animation-delay: 0s; animation-duration: 8s; }
	.snow span:nth-child(2) { left: 18%; animation-delay: 1.4s; width: 4px; height: 4px; }
	.snow span:nth-child(3) { left: 31%; animation-delay: 2.6s; animation-duration: 10s; }
	.snow span:nth-child(4) { left: 44%; animation-delay: 0.7s; width: 3px; height: 3px; }
	.snow span:nth-child(5) { left: 57%; animation-delay: 3.1s; }
	.snow span:nth-child(6) { left: 69%; animation-delay: 1.9s; width: 4px; height: 4px; animation-duration: 11s; }
	.snow span:nth-child(7) { left: 81%; animation-delay: 4s; width: 3px; height: 3px; }
	.snow span:nth-child(8) { left: 92%; animation-delay: 2.2s; }

	.twinkle span {
		position: absolute;
		width: 4px;
		height: 4px;
		background: var(--yellow);
		animation: twinkle 2.8s ease-in-out infinite;
	}
	.twinkle span:nth-child(1) { top: 18px; right: 28%; }
	.twinkle span:nth-child(2) { top: 26px; right: 24%; animation-delay: 0.9s; width: 3px; height: 3px; }
	.twinkle span:nth-child(3) { top: 16px; right: 20%; animation-delay: 1.6s; }

	@keyframes drift {
		from { transform: translateY(0); }
		to { transform: translateY(180px); }
	}
	@keyframes twinkle {
		0%, 100% { opacity: 0.25; }
		50% { opacity: 1; }
	}

	.countdown.compact {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		margin: 0 0 1.6rem;
		padding: 0.7rem 0.95rem;
		background: var(--green-dark);
		border: 3px solid var(--navy);
		color: var(--cream);
	}
	.holly {
		display: grid;
		place-items: center;
		flex: none;
	}
	.compact-copy {
		font-weight: 800;
		letter-spacing: -0.01em;
		color: var(--cream);
		font-variant-numeric: tabular-nums;
	}
	.compact-when,
	.compact-fjord {
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: 0.72rem;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--cream);
	}
	.compact-fjord {
		text-underline-offset: 3px;
	}

	@media (max-width: 520px) {
		.ribbon {
			flex-wrap: wrap;
		}
		.when {
			margin-left: 0;
			width: 100%;
			padding-left: 1.7rem;
		}
		.compact-when {
			display: none;
		}
		.compact-fjord {
			margin-left: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.snow span,
		.twinkle span {
			animation: none;
		}
		.snow {
			display: none;
		}
		.twinkle span {
			opacity: 0.7;
		}
	}
</style>
