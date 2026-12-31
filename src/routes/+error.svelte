<script lang="ts">
	import '$lib/styles/app.css';
	import { page } from '$app/state';
	import { looksLikeParseError } from '$lib/submit-error';

	const raw = $derived(page.error?.message ?? 'Something went wrong');
	const message = $derived(
		looksLikeParseError(raw)
			? 'Something went wrong loading this page. Refresh and try again. If you were submitting a project, nothing was saved.'
			: raw
	);
</script>

<svelte:head><title>Something went wrong · Expedition</title></svelte:head>

<main class="app-page">
	<div class="wrap">
		<section class="panel">
			<p class="section-label">{page.status}</p>
			<h1 class="app-title">Something went wrong</h1>
			<p>{message}</p>
			<p style="margin-top:1.2rem"><a class="btn" href="/dashboard">Back to dashboard</a></p>
		</section>
	</div>
</main>
