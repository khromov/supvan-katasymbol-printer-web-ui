<script lang="ts">
	import { CircleAlert, CircleCheck, Download, FolderOpen, Pencil, Save, Search, Trash2, Upload, X } from 'lucide-static';
	import { onMount } from 'svelte';
	import Icon from './Icon.svelte';
	import { editor } from '../stores/editor.svelte';
	import { templates, type Template } from '../stores/templates.svelte';

	let name = $state('');
	let renaming = $state<string | null>(null);
	let renameValue = $state('');
	let query = $state('');
	/** Height of the unfiltered list, kept while filtering so the dialog doesn't jump at every key. */
	let fullHeight = $state(0);
	let fileInput: HTMLInputElement;
	let nameInput: HTMLInputElement;
	let filterInput = $state<HTMLInputElement>();

	const taken = $derived(name.trim() ? templates.byName(name) : undefined);

	/** Lower case, with sizes written one way: "40 × 30 mm", "40*30" and "40x30" are the same. */
	const normalize = (s: string) =>
		s
			.toLowerCase()
			.replace(/(\d)\s*mm(?=x|\b)/g, '$1')
			.replace(/(\d)\s*[x×*]\s*(?=\d|$)/g, '$1x');

	const typed = $derived(query.trim().toLowerCase());
	/** The words of the filter; a template has to match all of them, by name or by size. */
	const words = $derived(normalize(query).split(/\s+/).filter(Boolean));
	const shown = $derived(
		templates.sorted.filter((t) => {
			// As written too: "5m" is in "Cable 5mm", but not once the mm is gone.
			const name = `${t.name.toLowerCase()}\n${normalize(t.name)}`;
			const { lengthMm: a, widthMm: b } = t.label;
			return name.includes(typed) || words.every((w) => name.includes(w) || `${a}x${b}`.startsWith(w) || `${b}x${a}`.startsWith(w));
		})
	);

	onMount(() => {
		templates.error = null;
		templates.notice = null;
		nameInput.focus();
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !renaming) templates.open = false;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	/**
	 * confirm(), then a moment for the page to catch up: it stands still while the question is up, and
	 * Chrome only shows it what another tab stored meanwhile afterwards. Changing the list before that
	 * would write over it.
	 */
	async function ask(question: string): Promise<boolean> {
		if (!confirm(question)) return false;
		await new Promise((r) => setTimeout(r));
		return true;
	}

	async function save() {
		if (!name.trim()) return;
		if (taken && !(await ask(`Replace the template "${taken.name}" with the current design?`))) return;
		if (!templates.save(name)) return;
		name = '';
		query = ''; // the filter could hide what was just saved
	}

	async function overwrite(t: Template) {
		if (await ask(`Replace "${t.name}" with the current design?`)) templates.overwrite(t);
	}

	async function remove(t: Template) {
		if (await ask(`Delete the template "${t.name}"?`)) templates.remove(t.id);
	}

	async function removeAll() {
		// Read before asking: what another tab saves while the question is up isn't part of the answer.
		const asked = templates.list;
		const what = asked.length === 1 ? 'your only template' : `all ${asked.length} templates`;
		if (!(await ask(`Delete ${what}? This can't be undone. To keep a copy, cancel and use "Export all templates" first.`))) return;
		templates.removeAll(asked);
		nameInput?.focus(); // gone if the dialog was closed in that moment
	}

	function startRename(t: Template) {
		renaming = t.id;
		renameValue = t.name;
	}

	function finishRename(e?: Event) {
		e?.preventDefault();
		if (renaming && renameValue.trim()) templates.rename(renaming, renameValue);
		renaming = null;
	}

	async function onFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		await templates.importFile(file);
		if (templates.notice) query = ''; // the filter could hide what was just added
	}

	function keepHeight(h: number | undefined) {
		if (h && !words.length) fullHeight = h;
	}

	function clearFilter() {
		query = '';
		filterInput?.focus();
	}

	const date = (ms: number) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
	/** Size as edited: turned labels show their sides swapped. */
	const size = (t: Template) => {
		const [a, b] = [t.label.lengthMm, t.label.widthMm];
		const landscape = t.orientation === 'landscape';
		return `${landscape ? Math.max(a, b) : Math.min(a, b)} × ${landscape ? Math.min(a, b) : Math.max(a, b)} mm · ${t.orientation}`;
	};
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" onclick={(e) => e.target === e.currentTarget && (templates.open = false)}>
	<div class="card" role="dialog" aria-modal="true" aria-labelledby="templates-title">
		<div class="head">
			<h2 id="templates-title">Templates</h2>
			<button class="btn sm icon ghost" onclick={() => (templates.open = false)} aria-label="Close"><Icon svg={X} size={16} /></button>
		</div>

		<form class="save" onsubmit={(e) => (e.preventDefault(), save())}>
			<input class="input" bind:this={nameInput} bind:value={name} placeholder="Name this design, e.g. Shelf label" maxlength="80" aria-label="Template name" />
			<button class="btn primary" type="submit" disabled={!name.trim()} title="Save the current design">
				<Icon svg={Save} size={15} /> {taken ? 'Replace' : 'Save'}
			</button>
			<button
				class="btn"
				type="button"
				onclick={() => templates.exportFile(editor.design, name.trim())}
				disabled={!name.trim()}
				title={name.trim() ? 'Download the current design as a file with this name' : 'Name the design first'}
			>
				<Icon svg={Download} size={15} /> Export
			</button>
		</form>

		{#if templates.error}
			<div class="error" role="alert"><Icon svg={CircleAlert} size={15} /> {templates.error}</div>
		{:else if templates.notice}
			<div class="notice" role="status"><Icon svg={CircleCheck} size={15} /> {templates.notice}</div>
		{/if}

		{#if templates.list.length}
			<div class="search">
				<Icon svg={Search} size={15} />
				<input
					bind:this={filterInput}
					bind:value={query}
					placeholder="Filter by name or size, e.g. 40x30"
					aria-label="Filter templates"
					onkeydown={(e) => e.key === 'Escape' && query && (e.stopPropagation(), (query = ''))}
				/>
				{#if query}
					<span class="count" role="status">{shown.length} of {templates.list.length}</span>
					<button class="clear" onclick={clearFilter} aria-label="Clear filter"><Icon svg={X} size={14} /></button>
				{/if}
			</div>
			<ul class="list" style:flex-basis={words.length ? `${fullHeight}px` : 'auto'} bind:clientHeight={null, keepHeight}>
				{#each shown as t (t.id)}
					<li>
						{#if renaming === t.id}
							<form class="rename" onsubmit={finishRename}>
								<input
									class="input"
									bind:value={renameValue}
									{@attach (node) => {
										node.focus();
										node.select();
									}}
									maxlength="80"
									aria-label="New name"
									onblur={() => finishRename()}
									onkeydown={(e) => e.key === 'Escape' && (e.stopPropagation(), (renaming = null))}
								/>
							</form>
						{:else}
							<button class="open" onclick={() => templates.apply(t.id)} title="Open this template">
								<b>{t.name}</b>
								<small>{size(t)} · {t.elements.length} {t.elements.length === 1 ? 'element' : 'elements'} · {date(t.savedAt)}</small>
							</button>
						{/if}
						<div class="actions">
							<button class="btn sm icon ghost" onclick={() => templates.apply(t.id)} title="Open"><Icon svg={FolderOpen} size={15} /></button>
							<button class="btn sm icon ghost" onclick={() => overwrite(t)} title="Save the current design over this one"><Icon svg={Save} size={15} /></button>
							<button class="btn sm icon ghost" onclick={() => startRename(t)} title="Rename"><Icon svg={Pencil} size={15} /></button>
							<button class="btn sm icon ghost" onclick={() => templates.exportFile(t, t.name)} title="Export to a file"><Icon svg={Download} size={15} /></button>
							<button class="btn sm icon ghost danger" onclick={() => remove(t)} title="Delete"><Icon svg={Trash2} size={15} /></button>
						</div>
					</li>
				{:else}
					<li class="none">No templates match “{query.trim()}”.</li>
				{/each}
			</ul>
		{:else}
			<p class="muted">No templates yet. Design a label, give it a name above and save it to use it again later.</p>
		{/if}

		<div class="files">
			<button class="btn sm" onclick={() => fileInput.click()} title="Open a file exported from this app: one template, or all templates"><Icon svg={Upload} size={14} /> Import file…</button>
			<button class="btn sm" onclick={() => templates.exportAll()} disabled={!templates.list.length} title={templates.list.length ? 'Download every template in one file' : 'No templates to export yet'}>
				<Icon svg={Download} size={14} /> Export all templates
			</button>
			<button
				class="btn sm danger"
				onclick={removeAll}
				disabled={!templates.list.length || !!words.length}
				title={!templates.list.length ? 'No templates to delete' : words.length ? 'Clear the filter to delete all templates' : 'Delete every template kept in this browser'}
			>
				<Icon svg={Trash2} size={14} /> Delete all templates
			</button>
		</div>
		<input type="file" accept=".json,application/json" bind:this={fileInput} onchange={onFile} hidden />
		<p class="note">
			Templates are kept in this browser. Export them to files for a backup or to use them on another computer. Opening a template
			replaces the label you're working on; Undo brings it back.
		</p>
	</div>
</div>

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		z-index: 50;
		display: grid;
		/* Not wider than the screen, however long the names in the list are. */
		grid-template-columns: minmax(0, 1fr);
		place-items: center;
		padding: 16px;
		background: color-mix(in oklab, var(--bg), transparent 30%);
		backdrop-filter: blur(4px);
	}

	.card {
		width: min(520px, 100%);
		max-height: calc(100vh - 32px);
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 18px 18px 16px;
		border-radius: 16px;
		background: var(--panel);
		border: 1px solid var(--line);
		box-shadow: 0 24px 64px rgb(0 0 0 / 0.18);
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	h2 {
		margin: 0;
		font-size: 18px;
		letter-spacing: -0.01em;
	}

	.save {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}

	/* On narrow screens the buttons drop below the name instead of squeezing it. */
	.save .input {
		flex: 1 1 180px;
		min-width: 0;
	}

	.error,
	.notice {
		display: flex;
		gap: 8px;
		align-items: flex-start;
		padding: 8px 10px;
		border-radius: 8px;
		background: var(--err-soft);
		color: var(--err);
		font-size: 13px;
		line-height: 1.4;
	}

	.notice {
		background: var(--ok-soft);
		color: var(--ok);
	}

	.search {
		display: flex;
		flex: none;
		align-items: center;
		gap: 8px;
		height: 36px;
		padding: 0 10px;
		border: 1px solid var(--line);
		border-radius: 8px;
		color: var(--muted);
	}

	.search:focus-within {
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-soft);
	}

	.search input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--text);
	}

	.count {
		font-size: 12px;
		white-space: nowrap;
	}

	.clear {
		display: inline-flex;
		padding: 2px;
		border: 0;
		background: transparent;
		color: var(--muted);
	}

	.list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
		overflow-y: auto;
		min-height: 0;
	}

	li {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 2px 4px 2px 0;
		border-radius: 9px;
	}

	li:not(.none):hover {
		background: var(--panel-2);
	}

	.none {
		padding: 9px 10px;
		overflow-wrap: anywhere;
		color: var(--muted);
		font-size: 13px;
	}

	.open {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
		padding: 7px 10px;
		border: 0;
		background: transparent;
		color: var(--text);
		text-align: left;
	}

	.open b,
	.open small {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.open small {
		color: var(--muted);
		font-size: 12px;
	}

	.rename {
		flex: 1;
		min-width: 0;
		padding: 4px 6px;
	}

	.rename .input {
		width: 100%;
	}

	.actions {
		display: flex;
		flex: none;
	}

	.danger:hover:not(:disabled) {
		color: var(--err);
	}

	.files {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}

	.muted,
	.note {
		margin: 0;
		color: var(--muted);
		font-size: 13px;
		line-height: 1.45;
	}

	.note {
		font-size: 12px;
		color: var(--faint);
	}

	/* Too short for a list that scrolls on its own: the whole dialog scrolls instead. */
	@media (max-height: 600px) {
		.card {
			overflow-y: auto;
		}

		.list {
			min-height: auto;
			overflow: visible;
		}
	}

	@media (max-width: 480px) {
		.actions .btn:nth-child(1) {
			display: none;
		}
	}
</style>
