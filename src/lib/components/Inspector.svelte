<script lang="ts">
	import {
		AlignCenter, AlignLeft, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart,
		ArrowDownToLine, ArrowUpToLine, Bold, Contrast, Copy, Italic, RotateCw, Trash2, Underline, Replace, Circle,
		Barcode, CircleAlert, Image, Info, Minus, QrCode, TriangleAlert, Square, Type, Shapes, Table, TableCellsMerge, TableCellsSplit, ArrowRight, ArrowDown
	} from 'lucide-static';
	import Icon from './Icon.svelte';
	import { editor, turnedLabel } from '../stores/editor.svelte';
	import { printer } from '../stores/printer.svelte';
	import {
		DEFAULT_BEND, DEFAULT_RING_SPAN, FONTS, cellAt, contentSize, mergeCells, resizeTableGrid, splitCell, tableCells, tableEdges,
		type DesignElement, type TableCell, type TableElement, type TextElement
	} from '../design/model';
	import { BARCODE_FORMATS, barcodeWarnings, encodeBarcode, isBarcodeFormat, layoutBarcode } from '../design/barcode';
	import { iconSvg } from '../design/icons';
	import { DEFAULT_EMOJI_GAMMA } from '../design/render';

	const el = $derived(editor.selected);
	let textArea = $state<HTMLTextAreaElement | HTMLInputElement>();
	/** Only a new request focuses; the field remounting on selection (e.g. a paste) must not. */
	let handledFocus = editor.focusRequest;

	$effect(() => {
		if (editor.focusRequest !== handledFocus && textArea) {
			handledFocus = editor.focusRequest;
			textArea.focus();
			textArea.select();
		}
	});

	const round = (v: number) => Math.round(v * 10) / 10;

	// ---- Tables ----
	let cellArea = $state<HTMLTextAreaElement>();
	let handledCellFocus = editor.cellFocusRequest;

	$effect(() => {
		if (editor.cellFocusRequest !== handledCellFocus && cellArea) {
			handledCellFocus = editor.cellFocusRequest;
			cellArea.focus();
			cellArea.select();
		}
	});

	/** The table cell being edited (its anchor, for merged cells). */
	const cell = $derived.by(() => {
		const t = editor.tableCell;
		if (el?.type !== 'table' || t?.id !== el.id) return null;
		return cellAt(el, t.r, t.c) ?? null;
	});

	function setCell(patch: Partial<TableCell>, record = true) {
		if (el?.type !== 'table' || !cell) return;
		const cells = $state.snapshot(el.cells) as TableCell[][];
		cells[cell.r][cell.c] = { ...cells[cell.r][cell.c], ...patch };
		if (record) set({ cells });
		else live({ cells });
	}

	/** The alignment all visible cells share, or null when they differ. */
	const tableAlign = $derived.by(() => {
		if (el?.type !== 'table') return null;
		const drawn = tableCells(el);
		const first = drawn[0]?.cell.align;
		return first && drawn.every((t) => t.cell.align === first) ? first : null;
	});

	/** Align every cell, also the ones hidden under a merge so they match after unmerging. */
	function setTableAlign(align: TableCell['align']) {
		if (el?.type !== 'table') return;
		const cells = ($state.snapshot(el.cells) as TableCell[][]).map((row) => row.map((c) => ({ ...c, align })));
		set({ cells });
	}

	/** Tab / Shift+Tab move to the next / previous cell, like a spreadsheet. */
	function cellKey(e: KeyboardEvent) {
		if (e.key !== 'Tab' || el?.type !== 'table' || !cell) return;
		const list = tableCells(el);
		const i = list.findIndex((t) => t.r === cell.r && t.c === cell.c);
		const next = list[i + (e.shiftKey ? -1 : 1)];
		if (!next) return;
		e.preventDefault();
		editor.checkpoint();
		editor.tableCell = { id: el.id, r: next.r, c: next.c };
		editor.cellFocusRequest++;
	}

	function setGrid(t: TableElement, rows: number, cols: number) {
		rows = Math.max(1, Math.min(30, Math.round(rows) || 1));
		cols = Math.max(1, Math.min(20, Math.round(cols) || 1));
		if (rows === t.rowHeights.length && cols === t.colWidths.length) return;
		set(resizeTableGrid($state.snapshot(t) as TableElement, rows, cols));
		const sel = editor.tableCell;
		if (sel?.id === t.id && (sel.r >= rows || sel.c >= cols)) editor.tableCell = null;
	}

	/** Column widths / row heights in mm, as the table is drawn. */
	function sizesMm(t: TableElement, axis: 'col' | 'row') {
		const box = contentSize(t);
		const e = axis === 'col' ? tableEdges(t.colWidths, box.w) : tableEdges(t.rowHeights, box.h);
		return e.slice(1).map((v, i) => v - e[i]);
	}

	/** Set one column width / row height in mm; the table grows or shrinks by the difference. */
	function setSizeMm(t: TableElement, axis: 'col' | 'row', i: number, mm: number) {
		const sizes = sizesMm(t, axis);
		sizes[i] = Math.max(1, mm);
		const total = sizes.reduce((a, b) => a + b, 0);
		// w/h are the box on the label; a quarter-turned table has its columns along the label's y.
		const quarter = t.rotation === 90 || t.rotation === 270;
		const alongW = (axis === 'col') !== quarter;
		set({ ...(axis === 'col' ? { colWidths: sizes } : { rowHeights: sizes }), ...(alongW ? { w: total } : { h: total }) });
	}

	function merge(dir: 'right' | 'down') {
		if (el?.type !== 'table' || !cell) return;
		const cells = mergeCells($state.snapshot(el) as TableElement, cell.r, cell.c, dir);
		if (cells) set({ cells });
	}

	function split() {
		if (el?.type !== 'table' || !cell) return;
		const cells = splitCell($state.snapshot(el) as TableElement, cell.r, cell.c);
		if (cells) set({ cells });
	}

	function set(patch: Partial<DesignElement>) {
		if (el) editor.update(el.id, patch);
	}

	function live(patch: Partial<DesignElement>) {
		if (el) editor.update(el.id, patch, false);
	}

	function num(e: Event) {
		const v = parseFloat((e.currentTarget as HTMLInputElement).value);
		return Number.isFinite(v) ? v : 0;
	}

	function rotate() {
		if (!el) return;
		const cx = el.x + el.w / 2;
		const cy = el.y + el.h / 2;
		set({ rotation: ((el.rotation + 90) % 360) as DesignElement['rotation'], w: el.h, h: el.w, x: cx - el.h / 2, y: cy - el.w / 2 });
	}

	function center(axis: 'x' | 'y') {
		if (!el) return;
		if (axis === 'x') set({ x: (editor.view.lengthMm - el.w) / 2 });
		else set({ y: (editor.view.widthMm - el.h) / 2 });
	}

	/** An angle as the sliders show it: -180..180, to a tenth of a degree. */
	const degrees = (v: number) => round(Math.abs(v) <= 180 ? v : v - 360 * Math.round(v / 360));

	// ---- Bar codes ----
	/** How the selected bar code comes out: its layout, or an error saying why it isn't printed. */
	const barcode = $derived(el?.type === 'barcode' ? layoutBarcode(el, contentSize(el), printer.dpmm) : null);

	/** Room between the selected bar code's box and the edges of what gets printed, seen from the code. */
	const barcodeRoom = $derived.by(() => {
		if (!el) return { start: 0, end: 0, top: 0, bottom: 0 };
		const label = { ...editor.label, padding: printer.blankEdges(editor.label) };
		const { lengthMm: W, widthMm: H, padding: blank } = editor.turned ? turnedLabel(label) : label;
		// Clockwise from the left, as each quarter turn moves the code's own sides on by one.
		const sides = [el.x - blank.left, el.y - blank.top, W - blank.right - el.x - el.w, H - blank.bottom - el.y - el.h];
		const [start, top, end, bottom] = sides.map((_, i) => sides[(i + el.rotation / 90) % 4]);
		return { start, end, top, bottom };
	});

	/** Bar codes whose content was typed here, so that it isn't taken for the sample they started with. */
	const typedBarcodes = new Set<string>();

	function setBarcodeFormat(format: string) {
		if (el?.type !== 'barcode' || !isBarcodeFormat(format)) return;
		// The sample a new code starts with changes along when the new format can't hold it.
		const sample = Object.values(BARCODE_FORMATS).some((f) => f.sample === el.value) && !typedBarcodes.has(el.id);
		set(sample && 'error' in encodeBarcode(format, el.value) ? { format, value: BARCODE_FORMATS[format].sample } : { format });
	}

	const typeIcon: Record<DesignElement['type'], string> = { text: Type, icon: Shapes, shape: Square, qr: QrCode, barcode: Barcode, image: Image, table: Table };
	const typeName = (e: DesignElement) =>
		e.type === 'text'
			? e.text.split('\n')[0] || 'Text'
			: e.type === 'icon'
				? e.name
				: e.type === 'shape'
					? e.shape
					: e.type === 'qr'
						? 'QR code'
						: e.type === 'barcode'
							? `Barcode ${e.value}`
							: e.type === 'table'
								? `Table ${e.rowHeights.length} × ${e.colWidths.length}`
								: 'Image';
</script>

<section class="inspector">
	{#if !el}
		<h3 class="section-title">Layers</h3>
		{#if editor.elements.length}
			<div class="layers">
				<!-- Front layer first; numbered from the back, so adding an element doesn't renumber the others. -->
				{#each [...editor.elements].reverse() as item, i (item.id)}
					<button class="layer" onclick={() => (editor.selectedId = item.id)}>
						<span class="num">{editor.elements.length - i}</span>
						{#if item.type === 'icon'}{@html iconSvg(item.name, 16, 2)}{:else}<Icon svg={item.type === 'shape' ? (item.shape === 'ellipse' ? Circle : item.shape === 'line' ? Minus : Square) : typeIcon[item.type]} size={16} />{/if}
						<span>{typeName(item)}</span>
					</button>
				{/each}
			</div>
			<button class="btn sm ghost danger" onclick={() => editor.clear()}><Icon svg={Trash2} size={14} /> Clear label</button>
		{:else}
			<p class="muted">Nothing on the label yet. Select an element on the label to edit it here.</p>
		{/if}
	{:else}
		<div class="head">
			<h3 class="section-title">{el.type === 'qr' ? 'QR code' : el.type}</h3>
			<div class="row tight">
				<button class="btn sm icon ghost" title="Rotate 90°" onclick={rotate}><Icon svg={RotateCw} size={15} /></button>
				<button class="btn sm icon ghost" class:active={el.invert} title="White on black" onclick={() => set({ invert: !el.invert })}><Icon svg={Contrast} size={15} /></button>
				<button class="btn sm icon ghost" title="Bring to front" onclick={() => editor.reorder(el.id, 'top')}><Icon svg={ArrowUpToLine} size={15} /></button>
				<button class="btn sm icon ghost" title="Send to back" onclick={() => editor.reorder(el.id, 'bottom')}><Icon svg={ArrowDownToLine} size={15} /></button>
				<button class="btn sm icon ghost" title="Duplicate (⌘D)" onclick={() => editor.duplicate(el.id)}><Icon svg={Copy} size={15} /></button>
				<button class="btn sm icon ghost danger" title="Delete (⌫)" onclick={() => editor.remove(el.id)}><Icon svg={Trash2} size={15} /></button>
			</div>
		</div>

		{#if el.type === 'text'}
			{@const t = el as TextElement}
			{@const ring = t.path === 'ellipse'}
			<textarea
				class="input"
				rows="3"
				bind:this={textArea}
				value={t.text}
				onfocus={() => editor.checkpoint()}
				oninput={(e) => live({ text: e.currentTarget.value })}
				placeholder="Type label text"
			></textarea>
			<label class="field">
				<span>Font</span>
				<select class="input" value={t.font} onchange={(e) => set({ font: e.currentTarget.value })}>
					{#each FONTS as f (f.family)}<option value={f.family} style:font-family={f.family}>{f.label}</option>{/each}
				</select>
			</label>
			<div class="row">
				<div class="segmented">
					<button class:on={t.bold} onclick={() => set({ bold: !t.bold })} title="Bold"><Icon svg={Bold} size={15} /></button>
					<button class:on={t.italic} onclick={() => set({ italic: !t.italic })} title="Italic"><Icon svg={Italic} size={15} /></button>
					<button class:on={t.underline} onclick={() => set({ underline: !t.underline })} title="Underline"><Icon svg={Underline} size={15} /></button>
				</div>
				<div class="segmented">
					<button class:on={t.align === 'left'} onclick={() => set({ align: 'left' })} title={ring ? 'Start at the position' : 'Align left'}><Icon svg={AlignLeft} size={15} /></button>
					<button class:on={t.align === 'center'} onclick={() => set({ align: 'center' })} title={ring ? 'Center on the position' : 'Center'}><Icon svg={AlignCenter} size={15} /></button>
					<button class:on={t.align === 'right'} onclick={() => set({ align: 'right' })} title={ring ? 'End at the position' : 'Align right'}><Icon svg={AlignRight} size={15} /></button>
				</div>
				{#if !ring}
					<div class="segmented">
						<button class:on={t.valign === 'top'} onclick={() => set({ valign: 'top' })} title="Top"><Icon svg={AlignVerticalJustifyStart} size={15} /></button>
						<button class:on={t.valign === 'middle'} onclick={() => set({ valign: 'middle' })} title="Middle"><Icon svg={AlignVerticalJustifyCenter} size={15} /></button>
						<button class:on={t.valign === 'bottom'} onclick={() => set({ valign: 'bottom' })} title="Bottom"><Icon svg={AlignVerticalJustifyEnd} size={15} /></button>
					</div>
				{/if}
			</div>
			<div class="field">
				<span>Shape</span>
				<div class="segmented">
					<button class:on={!t.path} onclick={() => set({ path: undefined })}>Straight</button>
					<button class:on={t.path === 'arc'} onclick={() => set({ path: 'arc' })}>Arc</button>
					<button class:on={ring} onclick={() => set({ path: 'ellipse' })} title="Around an ellipse that fills the box">Ellipse</button>
				</div>
			</div>
			{#if t.path === 'arc'}
				{@const bend = t.bend ?? DEFAULT_BEND}
				<label class="field">
					<span>Bend · {Math.abs(round(bend))}°{bend > 0 ? ' up' : bend < 0 ? ' down' : ''}</span>
					<input type="range" min="-180" max="180" step="5" value={bend} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ bend: num(e) })} />
				</label>
			{/if}
			{#if ring}
				{@const angle = degrees(t.ringAngle ?? 0)}
				{@const span = t.ringSpan ?? DEFAULT_RING_SPAN}
				<div class="field">
					<span>Runs along the</span>
					<div class="segmented">
						<button class:on={t.ringSide !== 'bottom'} onclick={() => set({ ringSide: 'top' })}>Top</button>
						<button class:on={t.ringSide === 'bottom'} onclick={() => set({ ringSide: 'bottom' })}>Bottom</button>
					</div>
				</div>
				<label class="field">
					<span>Position · {angle}°</span>
					<input type="range" min="-180" max="180" step="5" value={angle} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ ringAngle: num(e) })} />
				</label>
				<label class="field" class:disabled={!t.fit}>
					<span>Reaches around · {round(span)}°</span>
					<input type="range" min="30" max="360" step="10" value={span} disabled={!t.fit} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ ringSpan: num(e) })} />
				</label>
			{:else}
				{@const tilt = degrees(t.tilt ?? 0)}
				<div class="field">
					<span>Tilt (°)</span>
					<div class="tilt">
						<input type="range" min="-180" max="180" step="1" value={tilt} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ tilt: num(e) })} aria-label="Tilt" />
						<input class="input" type="number" step="1" value={tilt} onchange={(e) => set({ tilt: degrees(num(e)) })} aria-label="Tilt in degrees" />
					</div>
				</div>
			{/if}
			<div class="grid2">
				<label class="check">
					<input type="checkbox" checked={t.fit} onchange={(e) => set({ fit: e.currentTarget.checked })} />
					Fit text to box
				</label>
				<label class="field inline" class:disabled={t.fit}>
					<span>Size (pt)</span>
					<input class="input" type="number" min="4" max="200" step="0.5" value={t.size} disabled={t.fit} onchange={(e) => set({ size: Math.max(2, num(e)) })} />
				</label>
			</div>
			{#if /\p{Extended_Pictographic}/u.test(t.text)}
				<label class="check">
					<input type="checkbox" checked={t.ditherEmoji !== false} onchange={(e) => set({ ditherEmoji: e.currentTarget.checked })} />
					Dither emoji (keeps their shading)
				</label>
				{#if t.ditherEmoji !== false}
					{@const gamma = t.emojiGamma ?? DEFAULT_EMOJI_GAMMA}
					<label class="field">
						<span>Emoji darkness · {gamma.toFixed(1)}</span>
						<input type="range" min="0.8" max="3" step="0.1" value={gamma} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ emojiGamma: num(e) })} />
					</label>
					<label class="check">
						<input type="checkbox" checked={t.emojiOutline !== false} onchange={(e) => set({ emojiOutline: e.currentTarget.checked })} />
						Outline emoji
					</label>
				{/if}
			{/if}
			<label class="field">
				<span>Line spacing · {t.lineHeight.toFixed(2)}</span>
				<input type="range" min="0.8" max="2" step="0.05" value={t.lineHeight} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ lineHeight: num(e) })} />
			</label>
		{:else if el.type === 'icon'}
			<div class="icon-row">
				<div class="icon-preview">{@html iconSvg(el.name, 32, el.strokeWidth)}</div>
				<div class="icon-name">{el.name}</div>
				<button class="btn sm" onclick={() => (editor.iconReplaceTarget = el.id)}><Icon svg={Replace} size={14} /> Change</button>
			</div>
			<label class="field">
				<span>Stroke width · {el.strokeWidth.toFixed(2)}</span>
				<input type="range" min="0.75" max="4" step="0.25" value={el.strokeWidth} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ strokeWidth: num(e) })} />
			</label>
		{:else if el.type === 'shape'}
			<div class="grid2">
				<label class="field">
					<span>Thickness (mm)</span>
					<input class="input" type="number" min="0.1" max="10" step="0.1" value={round(el.thickness)} onchange={(e) => set({ thickness: Math.max(0.1, num(e)) })} />
				</label>
				{#if el.shape === 'rect'}
					<label class="field">
						<span>Corner radius (mm)</span>
						<input class="input" type="number" min="0" max="50" step="0.5" value={round(el.radius)} onchange={(e) => set({ radius: Math.max(0, num(e)) })} />
					</label>
				{/if}
			</div>
			{#if el.shape !== 'line'}
				<label class="check"><input type="checkbox" checked={el.fill} onchange={(e) => set({ fill: e.currentTarget.checked })} /> Filled</label>
			{/if}
		{:else if el.type === 'qr'}
			<label class="field">
				<span>Content (URL or text)</span>
				<textarea class="input" rows="2" bind:this={textArea} value={el.value} onfocus={() => editor.checkpoint()} oninput={(e) => live({ value: e.currentTarget.value })}></textarea>
			</label>
		{:else if el.type === 'barcode'}
			{@const info = BARCODE_FORMATS[el.format]}
			<label class="field">
				<span>Format</span>
				<select class="input" value={el.format} onchange={(e) => setBarcodeFormat(e.currentTarget.value)}>
					{#each Object.entries(BARCODE_FORMATS) as [id, f] (id)}<option value={id}>{f.label}</option>{/each}
				</select>
			</label>
			<label class="field">
				<span>Content</span>
				<input
					class="input"
					class:invalid={barcode && 'error' in barcode}
					type="text"
					inputmode={info.numeric ? 'numeric' : 'text'}
					autocomplete="off"
					spellcheck="false"
					bind:this={textArea}
					value={el.value}
					onfocus={() => editor.checkpoint()}
					oninput={(e) => {
						typedBarcodes.add(el.id);
						live({ value: e.currentTarget.value });
					}}
					placeholder={info.sample}
					aria-describedby="barcode-hint"
				/>
			</label>
			<div class="notes" aria-live="polite">
				<p class="muted small" id="barcode-hint">{info.hint}</p>
				{#if barcode && 'error' in barcode}
					<div class="note err"><Icon svg={CircleAlert} size={15} /><span>{barcode.error} The barcode won't be printed.</span></div>
				{:else if barcode}
					{#if barcode.note}<div class="note"><Icon svg={Info} size={15} /><span>{barcode.note}</span></div>{/if}
					{#each barcodeWarnings(el, barcode, contentSize(el), barcodeRoom, printer.dpmm) as msg (msg)}
						<div class="note warn"><Icon svg={TriangleAlert} size={15} /><span>{msg}</span></div>
					{/each}
				{/if}
			</div>
			<label class="check"><input type="checkbox" checked={el.showText} onchange={(e) => set({ showText: e.currentTarget.checked })} /> Show text under the bars</label>
		{:else if el.type === 'table'}
			{@const t = el as TableElement}
			<!-- Two levels: the selected cell first, then settings for the whole table. -->
			<div class="subhead">
				<h4 class="section-title">Selected cell</h4>
				{#if cell}<span>row {cell.r + 1}, column {cell.c + 1}{cell.rs > 1 || cell.cs > 1 ? ' (merged)' : ''}</span>{/if}
			</div>
			{#if cell}
				{@const c = t.cells[cell.r][cell.c]}
				<textarea
					class="input"
					rows="2"
					bind:this={cellArea}
					value={c.text}
					onfocus={() => editor.checkpoint()}
					oninput={(e) => setCell({ text: e.currentTarget.value }, false)}
					onkeydown={cellKey}
					placeholder="Type cell text (Tab: next cell)"
					aria-label="Cell text"
				></textarea>
				<div class="row">
					<div class="segmented">
						<button class:on={c.align === 'left'} onclick={() => setCell({ align: 'left' })} title="Align this cell left"><Icon svg={AlignLeft} size={15} /></button>
						<button class:on={c.align === 'center'} onclick={() => setCell({ align: 'center' })} title="Center this cell"><Icon svg={AlignCenter} size={15} /></button>
						<button class:on={c.align === 'right'} onclick={() => setCell({ align: 'right' })} title="Align this cell right"><Icon svg={AlignRight} size={15} /></button>
					</div>
					<div class="segmented">
						<button onclick={() => merge('right')} disabled={cell.c + cell.cs >= t.colWidths.length} title="Merge with the cell to the right">
							<Icon svg={TableCellsMerge} size={15} /><Icon svg={ArrowRight} size={12} />
						</button>
						<button onclick={() => merge('down')} disabled={cell.r + cell.rs >= t.rowHeights.length} title="Merge with the cell below">
							<Icon svg={TableCellsMerge} size={15} /><Icon svg={ArrowDown} size={12} />
						</button>
						<button onclick={split} disabled={cell.rs === 1 && cell.cs === 1} title="Unmerge"><Icon svg={TableCellsSplit} size={15} /></button>
					</div>
				</div>
			{:else}
				<p class="muted">Click a cell on the label to type in it. Drag the lines between cells to resize them.</p>
			{/if}
			<div class="subhead">
				<h4 class="section-title">Whole table</h4>
			</div>
			<div class="grid2">
				<label class="field">
					<span>Rows</span>
					<input class="input" type="number" min="1" max="30" step="1" value={t.rowHeights.length} onchange={(e) => setGrid(t, num(e), t.colWidths.length)} />
				</label>
				<label class="field">
					<span>Columns</span>
					<input class="input" type="number" min="1" max="20" step="1" value={t.colWidths.length} onchange={(e) => setGrid(t, t.rowHeights.length, num(e))} />
				</label>
			</div>
			<div class="field">
				<span>Column widths (mm)</span>
				<div class="sizes">
					{#each sizesMm(t, 'col') as v, i (i)}
						<input class="input" type="number" min="1" step="0.5" value={round(v)} onchange={(e) => setSizeMm(t, 'col', i, num(e))} aria-label="Column {i + 1} width" />
					{/each}
				</div>
			</div>
			<div class="field">
				<span>Row heights (mm)</span>
				<div class="sizes">
					{#each sizesMm(t, 'row') as v, i (i)}
						<input class="input" type="number" min="1" step="0.5" value={round(v)} onchange={(e) => setSizeMm(t, 'row', i, num(e))} aria-label="Row {i + 1} height" />
					{/each}
				</div>
			</div>
			<div class="grid2">
				<label class="check">
					<input type="checkbox" checked={t.border} onchange={(e) => set({ border: e.currentTarget.checked })} />
					Borders
				</label>
				<label class="field inline" class:disabled={!t.border}>
					<span>Line (mm)</span>
					<input class="input" type="number" min="0.1" max="3" step="0.05" value={Math.round(t.borderWidth * 100) / 100} disabled={!t.border} onchange={(e) => set({ borderWidth: Math.max(0.1, num(e)) })} />
				</label>
			</div>
			<label class="field">
				<span>Font</span>
				<select class="input" value={t.font} onchange={(e) => set({ font: e.currentTarget.value })}>
					{#each FONTS as f (f.family)}<option value={f.family} style:font-family={f.family}>{f.label}</option>{/each}
				</select>
			</label>
			<div class="row">
				<div class="segmented">
					<button class:on={t.bold} onclick={() => set({ bold: !t.bold })} title="Bold"><Icon svg={Bold} size={15} /></button>
				</div>
				<!-- None is highlighted while cells are aligned differently. -->
				<div class="segmented">
					<button class:on={tableAlign === 'left'} onclick={() => setTableAlign('left')} title="Align all cells left"><Icon svg={AlignLeft} size={15} /></button>
					<button class:on={tableAlign === 'center'} onclick={() => setTableAlign('center')} title="Center all cells"><Icon svg={AlignCenter} size={15} /></button>
					<button class:on={tableAlign === 'right'} onclick={() => setTableAlign('right')} title="Align all cells right"><Icon svg={AlignRight} size={15} /></button>
				</div>
				<div class="segmented">
					<button class:on={t.valign === 'top'} onclick={() => set({ valign: 'top' })} title="Top"><Icon svg={AlignVerticalJustifyStart} size={15} /></button>
					<button class:on={t.valign === 'middle'} onclick={() => set({ valign: 'middle' })} title="Middle"><Icon svg={AlignVerticalJustifyCenter} size={15} /></button>
					<button class:on={t.valign === 'bottom'} onclick={() => set({ valign: 'bottom' })} title="Bottom"><Icon svg={AlignVerticalJustifyEnd} size={15} /></button>
				</div>
			</div>
			<div class="grid2">
				<label class="field">
					<span>Size (pt)</span>
					<input class="input" type="number" min="3" max="72" step="0.5" value={t.size} onchange={(e) => set({ size: Math.max(2, num(e)) })} />
				</label>
				<label class="field">
					<span>Cell padding (mm)</span>
					<input class="input" type="number" min="0" max="10" step="0.1" value={round(t.padding)} onchange={(e) => set({ padding: Math.max(0, num(e)) })} />
				</label>
			</div>
		{:else if el.type === 'image'}
			<div class="checks">
				<label class="check"><input type="checkbox" checked={el.dither} onchange={(e) => set({ dither: e.currentTarget.checked })} /> Dither (for photos)</label>
				<label class="check"><input type="checkbox" checked={!!el.colorAsBlack} onchange={(e) => set({ colorAsBlack: e.currentTarget.checked })} /> Colours print as black</label>
			</div>
			<label class="field">
				<span>Threshold · {el.threshold}</span>
				<input type="range" min="10" max="245" step="1" value={el.threshold} onpointerdown={() => editor.checkpoint()} oninput={(e) => live({ threshold: num(e) })} />
			</label>
		{/if}

		<div class="geom">
			<label class="field"><span>X (mm)</span><input class="input" type="number" step="0.5" value={round(el.x)} onchange={(e) => set({ x: num(e) })} /></label>
			<label class="field"><span>Y (mm)</span><input class="input" type="number" step="0.5" value={round(el.y)} onchange={(e) => set({ y: num(e) })} /></label>
			<label class="field"><span>Width</span><input class="input" type="number" min="1" step="0.5" value={round(el.w)} onchange={(e) => set({ w: Math.max(1, num(e)) })} /></label>
			<label class="field"><span>Height</span><input class="input" type="number" min="1" step="0.5" value={round(el.h)} onchange={(e) => set({ h: Math.max(1, num(e)) })} /></label>
		</div>
		<div class="row">
			<button class="btn sm" onclick={() => center('x')}>Center horizontally</button>
			<button class="btn sm" onclick={() => center('y')}>Center vertically</button>
		</div>
	{/if}
</section>

<style>
	.inspector {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	/* Heading of a group of settings inside one element's inspector. */
	.subhead {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
		padding-top: 10px;
		border-top: 1px solid var(--line);
	}

	.subhead .section-title {
		margin: 0;
	}

	.subhead span {
		font-size: 12px;
		color: var(--muted);
	}

	.head .section-title {
		margin: 0;
	}

	.tight {
		gap: 0;
	}

	.row {
		flex-wrap: wrap;
	}

	.segmented button {
		min-width: 30px;
	}

	.check {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
		align-self: end;
		height: 34px;
	}

	/* `align-self: end` lines a checkbox up with the input beside it in a grid; on its own row in
	   the panel it would push the checkbox to the right edge instead. */
	.inspector > .check,
	.checks .check {
		align-self: start;
	}

	/* Checkboxes that belong together, stacked closely. */
	.checks {
		display: flex;
		flex-direction: column;
	}

	.checks .check {
		height: 26px;
	}

	.field.disabled {
		opacity: 0.5;
	}

	.sizes {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
		gap: 6px;
	}

	.sizes .input {
		padding: 0 6px;
	}

	.geom {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 6px;
	}

	.geom .input {
		padding: 0 6px;
	}

	input[type='range'] {
		width: 100%;
		accent-color: var(--accent);
	}

	.tilt {
		display: grid;
		grid-template-columns: 1fr 64px;
		align-items: center;
		gap: 8px;
	}

	.icon-row {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.icon-preview {
		width: 48px;
		height: 48px;
		display: grid;
		place-items: center;
		border-radius: 10px;
		background: var(--panel-2);
		border: 1px solid var(--line);
	}

	.icon-name {
		flex: 1;
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.layers {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-height: 220px;
		overflow: auto;
	}

	.layer {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border: 0;
		border-radius: 7px;
		background: transparent;
		text-align: left;
		color: var(--text);
	}

	.layer:hover {
		background: var(--panel-2);
	}

	.layer span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.layer .num {
		flex: none;
		min-width: 14px;
		text-align: right;
		color: var(--muted);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}

	.notes {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.note {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 8px;
		font-size: 13px;
		line-height: 1.35;
		overflow-wrap: anywhere;
		background: var(--panel-2);
		color: var(--muted);
	}

	.note.err {
		background: var(--err-soft);
		color: var(--err);
	}

	.note.warn {
		background: var(--warn-soft);
		color: var(--warn);
	}

	.input.invalid {
		border-color: var(--err);
	}

	.small {
		font-size: 12px;
	}

	.danger:hover:not(:disabled) {
		color: var(--err);
	}

	.muted {
		color: var(--muted);
		margin: 0;
		font-size: 13px;
	}
</style>
