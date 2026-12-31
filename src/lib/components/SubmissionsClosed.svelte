<script lang="ts">
	import { FJORD_IT_URL } from '$lib/closing';

	let {
		resubmitHint = false,
		resubmitClosedMessage = null
	}: {
		/** Dashboard / submit page: needs-changes resubmits stay open during their window. */
		resubmitHint?: boolean;
		/** When set, this is a closed resubmit window rather than the new-submission close. */
		resubmitClosedMessage?: string | null;
	} = $props();
</script>

<section class="closed panel" aria-labelledby="submissions-closed-title">
	<p class="section-label">Closed</p>
	<h1 class="app-title" id="submissions-closed-title">
		{resubmitClosedMessage ? 'Resubmit window closed.' : 'New submissions are closed.'}
	</h1>
	<p class="copy">
		{#if resubmitClosedMessage}
			{resubmitClosedMessage}
		{:else}
			Expedition closed on 1 January. Unfinished projects can continue on Fjord It.
			{#if resubmitHint}
				If a reviewer asked for changes, resubmit by the date on your dashboard.
			{/if}
		{/if}
	</p>
	<div class="actions">
		<a class="btn" href={FJORD_IT_URL} target="_blank" rel="noopener noreferrer">Go to Fjord It</a>
		<a class="btn btn-outline" href="/dashboard">Back to dashboard</a>
	</div>
</section>

<style>
	.closed {
		max-width: 640px;
		padding: clamp(1.5rem, 4vw, 2.2rem);
		background: var(--white);
		border: 3px solid var(--navy);
	}
	.app-title {
		font-size: clamp(1.6rem, 4vw, 2.2rem);
	}
	.copy {
		margin: 0.8rem 0 1.4rem;
		max-width: 52ch;
		font-weight: 600;
		color: var(--navy);
		line-height: 1.45;
	}
	.actions {
		display: flex;
		gap: 0.8rem;
		flex-wrap: wrap;
	}
</style>
