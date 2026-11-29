<script lang="ts">
	import '$lib/styles/app.css';
	import Footer from '$lib/components/Footer.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>Banned · Expedition</title></svelte:head>

<main class="app-page">
	<div class="wrap">
		<section class="panel banned">
			<h1>{data.message}</h1>
			<p>
				You can’t submit projects, claim hours, arrange travel, use the shop, request grants, or refer friends.
				If you think this is a mistake, write to the organisers.
			</p>
			<form method="POST" action="/auth/logout">
				<button class="btn" type="submit">Sign out</button>
			</form>
		</section>
	</div>
</main>
<Footer />

<style>
	.banned {
		max-width: 40rem;
		border: 3px solid var(--navy);
	}
	h1 {
		font-size: clamp(1.6rem, 4vw, 2.2rem);
		letter-spacing: -0.03em;
		margin-bottom: 0.8rem;
	}
	p {
		margin-bottom: 1.4rem;
		color: var(--slate);
	}
</style>
