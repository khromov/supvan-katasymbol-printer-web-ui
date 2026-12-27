/**
 * Designs for scripts/test-roundtrip.ts, built in the browser with the editor's own store and
 * element constructors. Positions are deliberately off the dot grid, as dragging leaves them, so a
 * rounding step added to export or import shows up.
 */
import { loadCatalog, withTapeLength } from '../../src/lib/catalog';
import type { BarcodeFormat } from '../../src/lib/design/barcode';
import {
	makeBarcode,
	makeIcon,
	makeImage,
	makeQr,
	makeShape,
	makeTable,
	makeText,
	mergeCells,
	resizeTableGrid,
	type DesignElement,
	type ImageElement,
	type ShapeElement,
	type TableCell,
	type TableElement,
	type TextElement
} from '../../src/lib/design/model';
import { prepareAssets } from '../../src/lib/design/render';
import { editor } from '../../src/lib/stores/editor.svelte';
import type { LabelSpec } from '../../src/lib/printer/types';
import { LIMITS, LOOKALIKES, NO_LATIN } from './losses';

export interface Case {
	name: string;
	build(): void | Promise<void>;
}

const W = () => editor.view.lengthMm;
const H = () => editor.view.widthMm;
type Box = [x: number, y: number, w: number, h: number];
const at = ([x, y, w, h]: Box) => ({ x, y, w, h });

/** Start an empty design on a T50/T80 catalog label. */
async function start(id: string, change: (l: LabelSpec) => LabelSpec = (l) => l) {
	const label = (await loadCatalog('t5080')).find((l) => l.id === id);
	if (!label) throw new Error(`No label ${id} in the catalog`);
	editor.loadDesign({ label: change(label), orientation: label.lengthMm >= label.widthMm ? 'landscape' : 'portrait', elements: [] });
}

const text = (value: string, box: Box, patch: Partial<TextElement> = {}) => editor.add({ ...makeText(W(), H(), value), ...at(box), ...patch });
const icon = (name: string, box: Box, patch: Partial<DesignElement> = {}) => editor.add({ ...makeIcon(W(), H(), name), ...at(box), ...patch } as DesignElement);
const shape = (kind: ShapeElement['shape'], box: Box, patch: Partial<ShapeElement> = {}) => editor.add({ ...makeShape(W(), H(), kind), ...at(box), ...patch });
const qr = (value: string, box: Box, patch: Partial<DesignElement> = {}) => editor.add({ ...makeQr(W(), H(), value), ...at(box), ...patch } as DesignElement);

const barcode = (format: BarcodeFormat, value: string, box: Box, patch: Partial<DesignElement> = {}) =>
	editor.add({ ...makeBarcode(W(), H(), format), ...at(box), value, ...patch } as DesignElement);

/** Add an image and wait until it has loaded: people add them one at a time, seeing each appear. */
async function image(src: string, box: Box, patch: Partial<ImageElement> = {}) {
	const el = { ...makeImage(W(), H(), src, box[2] / box[3]), ...at(box), ...patch };
	await prepareAssets({ elements: [el] });
	editor.add(el);
}

function table(cells: TableCell[][], box: Box, patch: Partial<TableElement> = {}) {
	const el = { ...makeTable(W(), H()), ...at(box) };
	editor.add({ ...el, ...resizeTableGrid(el, cells.length, cells[0].length), cells, ...patch });
	return editor.elements[editor.elements.length - 1] as TableElement;
}

/** A detached copy, for model functions that expect plain data. */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const cell = (value: string, align: TableCell['align'] = 'left'): TableCell => ({ text: value, align });

/**
 * A picture with a gradient, light colours and hard edges. Each `seed` gives different image data,
 * so no case finds its image already loaded by another one.
 */
function picture(seed: number, type = 'image/png'): string {
	const c = document.createElement('canvas');
	c.width = 160;
	c.height = 120;
	const ctx = c.getContext('2d')!;
	const sky = ctx.createLinearGradient(0, 0, 160, 120);
	sky.addColorStop(0, '#ffffff');
	sky.addColorStop(1, `hsl(${seed * 47} 45% 25%)`);
	ctx.fillStyle = sky;
	ctx.fillRect(0, 0, 160, 120);
	ctx.fillStyle = '#ffd400';
	ctx.beginPath();
	ctx.arc(48, 44, 28, 0, Math.PI * 2);
	ctx.fill();
	ctx.fillStyle = '#ff8a3c';
	ctx.fillRect(92, 18, 44, 34);
	ctx.fillStyle = '#111';
	ctx.fillRect(12 + seed, 92, 70, 10);
	return c.toDataURL(type, 0.9);
}

/** An SVG of a black bar `width` wide (two digits) on a 100 x 100 picture; the rest of the file is the same for every width. */
const bar = (width: number) =>
	'data:image/svg+xml;base64,' +
	btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="${width}" height="100" fill="#000"/><g stroke="none" stroke-linecap="round" stroke-linejoin="round"></g></svg>`);

/** One of each element type, for the cases that treat them all alike. */
async function oneOfEach(seed: number, boxes: Record<'text' | 'icon' | 'shape' | 'qr' | 'image' | 'table', Box>, patch: Partial<DesignElement> = {}) {
	text('Fit me', boxes.text, patch as Partial<TextElement>);
	icon('wrench', boxes.icon, patch);
	shape('rect', boxes.shape, { radius: 1.2, ...(patch as Partial<ShapeElement>) });
	qr('https://example.com/r', boxes.qr, patch);
	await image(picture(seed), boxes.image, patch as Partial<ImageElement>);
	table([[cell('A1'), cell('B1', 'right')], [cell('A2', 'center'), cell('B2')]], boxes.table, { size: 6, ...(patch as Partial<TableElement>) });
}

const UPRIGHT = {
	text: [2.137, 2.211, 24.3, 9.17] as Box,
	icon: [29.713, 1.937, 9.2, 9.2] as Box,
	shape: [2.413, 14.119, 12.31, 9.57] as Box,
	qr: [17.219, 13.871, 13.3, 13.3] as Box,
	image: [32.377, 13.633, 14.2, 10.65] as Box,
	table: [2.731, 29.417, 43.9, 17.3] as Box
};

export const CASES: Case[] = [
	{ name: 'empty label', build: () => start('5497') },
	{
		name: 'text, auto-fit',
		async build() {
			await start('5512');
			text('Storage box 12\nKitchen', [3.137, 2.711, 43.37, 17.29]);
			text('Merriweather åäö', [4.219, 22.377, 40.13, 8.61], { font: 'Merriweather', bold: false, align: 'left', valign: 'top' });
			text('Handwritten gd', [2.913, 32.619, 41.7, 11.43], { font: 'Caveat', align: 'right', valign: 'bottom' });
			text('BEBAS 0123', [5.551, 46.127, 38.29, 9.33], { font: 'Bebas Neue', bold: false });
			text('Archivo', [3.333, 57.913, 20.77, 9.1], { font: 'Archivo Black', bold: false });
			text('mono_1l', [26.017, 58.219, 20.9, 7.7], { font: 'Roboto Mono' });
			text('Condensed text that wraps', [3.871, 68.377, 42.1, 9.9], { font: 'Roboto Condensed', align: 'left' });
		}
	},
	{
		name: 'text, fixed size',
		async build() {
			await start('5512');
			text('Fixed 14 pt bold', [3.371, 3.119, 44.1, 8.3], { fit: false, size: 14 });
			text('Italic, 11 pt', [3.913, 13.527, 43.3, 7.1], { fit: false, size: 11, bold: false, italic: true, align: 'left' });
			text('Underlined', [4.127, 22.431, 41.9, 8.7], { fit: false, size: 16, underline: true, align: 'right', valign: 'top' });
			text('A longer paragraph that has to wrap over several lines, set loosely.', [3.619, 34.223, 42.7, 24.1], {
				fit: false,
				size: 10.5,
				bold: false,
				font: 'Merriweather',
				align: 'left',
				valign: 'bottom',
				lineHeight: 1.45
			});
			text('Georgia', [4.733, 61.379, 40.3, 10.9], { fit: false, size: 18, font: 'Georgia', bold: false });
		}
	},
	{
		name: NO_LATIN,
		async build() {
			await start('5512');
			text('שלום', [3.119, 2.713, 43.3, 14.1], { font: 'Merriweather' });
			text('Привет', [3.377, 19.219, 42.9, 13.7], { font: 'Caveat', valign: 'top' });
			text('Склад', [3.613, 35.377, 41.7, 9.3], { font: 'Roboto Condensed', fit: false, size: 17, valign: 'bottom' });
			table([[cell('שלום'), cell('עולם', 'right')], [cell('温度', 'center'), cell('湿度')]], [3.219, 47.713, 43.1, 21.9], { font: 'Roboto Mono', size: 13 });
		}
	},
	{
		name: 'text with emoji',
		async build() {
			await start('5497');
			text('Fragile 🍎🌻', [2.319, 2.177, 35.7, 11.3]);
			text('🍎 🐸 no dither', [2.777, 14.619, 34.9, 6.9], { ditherEmoji: false });
			text('🍋 dark 🐟', [3.071, 21.913, 34.1, 7.1], { emojiGamma: 2.2, emojiOutline: false });
		}
	},
	{
		name: 'text, tilted and bent',
		async build() {
			await start('5512');
			text('Tilted 🍎 box', [2.377, 2.219, 45.1, 17.3], { tilt: -12.5 });
			text('Steep words that wrap', [3.119, 21.377, 14.7, 24.3], { tilt: 62, rotation: 90, align: 'left', valign: 'top', font: 'Roboto Condensed' });
			text('Upside down', [19.613, 21.913, 27.7, 7.1], { tilt: 180, fit: false, size: 11 });
			text('Bent upwards gÅ', [19.219, 31.377, 28.3, 14.9], { path: 'arc', bend: 140, font: 'Caveat' });
			text('Bent down\nin two lines', [2.613, 48.133, 44.9, 17.7], { path: 'arc', bend: -75, underline: true, align: 'right' });
			text('Bent white 🐸', [3.377, 67.219, 43.7, 11.3], { path: 'arc', tilt: 6, invert: true, italic: true });
		}
	},
	{
		name: LIMITS,
		async build() {
			await start('5560');
			// The first word alone is too long for the box.
			text('Extraordinarily fine print', [2.377, 1.619, 21.3, 21.7], { tilt: 25, fit: false, size: 12, lineHeight: 1.3 });
			text('Steep words that wrap', [43.219, 1.713, 32.1, 19.7], { tilt: 45, font: 'Roboto Condensed' });
			text('שלום', [79.133, 1.619, 30, 21], { path: 'arc', bend: -180 });
			// Letters wide enough that moving them in from the edge moves them out at a side.
			text('██████████', [10.377, 1.619, 98.89, 46.16], { path: 'ellipse', ringSide: 'bottom', ringAngle: 103.9, ringSpan: 266, align: 'left', font: 'Merriweather', underline: true, lineHeight: 1.86 });
		}
	},
	{
		name: 'text around a round label',
		async build() {
			await start('5472');
			text('Around the top 🌻', [1.619, 1.713, 48.7, 48.7], { path: 'ellipse', ringAngle: -15, ringSpan: 220 });
			text('Along the bottom', [1.619, 1.713, 48.7, 48.7], { path: 'ellipse', ringSide: 'bottom', fit: false, size: 11.5, font: 'Merriweather' });
			text('Starts on the right, all the way round', [12.377, 14.133, 27.3, 22.9], { path: 'ellipse', align: 'left', ringAngle: 90, ringSpan: 350, rotation: 270 });
		}
	},
	{
		name: 'icons',
		async build() {
			await start('5497');
			icon('coffee', [2.219, 2.371, 14.7, 14.7]);
			icon('truck', [19.633, 1.913, 11.3, 11.3], { strokeWidth: 1.25 } as Partial<DesignElement>);
			icon('snowflake', [31.377, 3.519, 6.3, 6.3], { strokeWidth: 3 } as Partial<DesignElement>);
			icon('key', [34.119, 24.733, 3.1, 3.1]);
			icon('triangle-alert', [21.713, 16.377, 9.9, 9.9]);
		}
	},
	{
		name: 'shapes',
		async build() {
			await start('5497');
			shape('rect', [1.619, 1.377, 36.7, 27.1], { radius: 0 });
			shape('rect', [3.713, 3.219, 13.3, 8.9], { radius: 2.3, thickness: 1.1 });
			shape('rect', [19.177, 3.613, 9.3, 7.7], { fill: true, radius: 1.5 });
			shape('ellipse', [30.377, 3.911, 6.1, 9.7], { thickness: 0.35 });
			shape('ellipse', [4.219, 14.733, 9.9, 9.9], { fill: true });
			shape('line', [16.119, 15.377, 20.3, 2], { thickness: 0.7 });
			shape('line', [16.613, 19.219, 19.7, 2], { thickness: 0.3, dashed: true });
			shape('line', [17.371, 23.119, 2, 4.1], { rotation: 90, thickness: 1.3 });
		}
	},
	{
		name: 'QR codes',
		async build() {
			await start('5497');
			qr('https://example.com', [2.377, 3.119, 16.7, 16.7]);
			qr('WIFI:T:WPA;S:Guest network;P:correct horse battery staple;;', [20.219, 8.613, 18.1, 18.1]);
		}
	},
	{
		name: 'barcodes',
		async build() {
			await start('5512');
			barcode('code128', 'SN-0042/a', [2.377, 2.619, 45.1, 9.3]);
			barcode('ean13', '4006381333931', [2.713, 13.219, 30.7, 11.3]);
			barcode('ean8', '9638507', [2.133, 26.119, 21.9, 8.7]);
			barcode('upca', '036000291452', [3.377, 36.613, 31.1, 9.9]);
			barcode('code39', 'SHELF 7', [2.619, 48.127, 45.3, 8.1], { showText: false } as Partial<DesignElement>);
			barcode('itf', '003141592653', [2.919, 58.377, 26.3, 7.7]);
			barcode('itf14', '15400141288763', [2.219, 68.133, 38.7, 9.1]);
			barcode('codabar', 'A40156B', [30.377, 57.619, 17.9, 8.3]);
		}
	},
	{
		name: 'barcodes, turned and inverted',
		async build() {
			await start('5512');
			barcode('ean13', '978014300723', [2.377, 2.619, 11.3, 30.7], { rotation: 90 });
			barcode('code128', 'inverted', [16.713, 3.133, 30.9, 9.7], { invert: true });
			barcode('upca', '72527273070', [16.219, 15.377, 31.7, 10.1], { rotation: 180 });
			barcode('code39', 'TURN', [36.133, 28.619, 10.7, 33.3], { rotation: 270 });
		}
	},
	{
		name: 'images',
		async build() {
			await start('5512');
			await image(picture(11), [2.377, 2.619, 22.1, 16.575]);
			await image(picture(12), [26.133, 2.913, 21.3, 15.975], { dither: false });
			await image(picture(13), [2.719, 21.377, 21.7, 16.275], { dither: false, colorAsBlack: true });
			await image(picture(14), [26.519, 21.133, 20.9, 15.675], { colorAsBlack: true, threshold: 150 });
			await image(picture(15), [3.177, 40.219, 20.3, 15.225], { dither: false, threshold: 200 });
			await image(picture(16, 'image/jpeg'), [26.377, 39.713, 20.7, 15.525], { invert: true });
			await image(picture(17, 'image/jpeg'), [16.619, 57.377, 15.3, 20.4], { rotation: 90 });
		}
	},
	{
		// A bar 18 wide and one 90 wide, in files of the same length that end alike: only a few
		// characters in the middle differ. The test checks that the second is drawn as itself.
		name: LOOKALIKES,
		async build() {
			await start('5512');
			await image(bar(18), [2.377, 2.619, 20, 20], { dither: false });
			await image(bar(90), [26.133, 2.913, 20, 20], { dither: false });
		}
	},
	{
		// Between them every mix of dithering and "Colours print as black", each at another turn.
		name: 'images, white on black',
		async build() {
			await start('5512');
			await image(picture(18), [2.377, 2.619, 22.1, 16.575], { invert: true });
			await image(picture(19), [27.133, 2.913, 15.975, 21.3], { invert: true, rotation: 90, dither: false });
			await image(picture(20), [2.719, 27.377, 21.7, 16.275], { invert: true, rotation: 180, colorAsBlack: true });
			await image(picture(21), [26.519, 27.133, 15.675, 20.9], { invert: true, rotation: 270, dither: false, colorAsBlack: true });
		}
	},
	{
		// Copied with Cmd/Ctrl+D: two elements with the same image data, which no other case has.
		name: 'image and its duplicate',
		async build() {
			await start('5497');
			await image(picture(3), [2.377, 2.619, 16.3, 12.225]);
			editor.duplicate();
			editor.update(editor.selectedId!, { x: 20.713, y: 14.377 });
		}
	},
	{
		name: 'table, plain',
		async build() {
			await start('5497');
			table([[cell('Item'), cell('Qty')], [cell('Screws'), cell('40')], [cell('Nuts'), cell('125')]], [2.619, 3.377, 34.7, 23.9]);
		}
	},
	{
		name: 'table, merged and uneven',
		async build() {
			await start('5512');
			const t = table(
				[
					[cell('Spare parts', 'center'), cell(''), cell('')],
					[cell('Left'), cell('Centre', 'center'), cell('Right', 'right')],
					[cell('Tall cell that wraps', 'center'), cell('7', 'right'), cell('x')],
					[cell(''), cell('Wide', 'right'), cell('')]
				],
				[2.377, 3.219, 45.3, 42.7],
				{ colWidths: [21.37, 9.113, 14.79], rowHeights: [7.219, 11.93, 6.377, 17.1], borderWidth: 0.45, padding: 1.1, font: 'Roboto Condensed', size: 9.5, bold: true, valign: 'top' }
			);
			for (const [r, c, dir] of [[0, 0, 'right'], [0, 0, 'right'], [2, 0, 'down'], [3, 1, 'right']] as const) {
				const cells = mergeCells(plain(t), r, c, dir);
				if (!cells) throw new Error(`Can't merge ${r},${c} ${dir}`);
				editor.update(t.id, { cells });
			}
			table([[cell('No'), cell('border', 'right')], [cell('at', 'center'), cell('all')]], [4.713, 50.377, 40.1, 21.3], {
				border: false,
				font: 'Merriweather',
				size: 12,
				valign: 'bottom',
				colWidths: [3, 5]
			});
		}
	},
	{
		name: 'every type turned 90°',
		async build() {
			await start('5509');
			await oneOfEach(4, { ...UPRIGHT, text: [2.137, 2.211, 9.17, 24.3], icon: [14.713, 2.937, 9.2, 9.2], shape: [13.413, 16.119, 9.57, 12.31], qr: [26.219, 2.871, 13.3, 13.3], image: [26.377, 18.633, 10.65, 14.2], table: [4.731, 34.417, 41.9, 12.3] }, { rotation: 90 });
		}
	},
	{
		name: 'every type turned 180°',
		async build() {
			await start('5509');
			await oneOfEach(5, UPRIGHT, { rotation: 180 });
		}
	},
	{
		name: 'every type turned 270°',
		async build() {
			await start('5509');
			await oneOfEach(6, { ...UPRIGHT, table: [30.731, 14.417, 16.9, 33.3], image: [2.377, 27.633, 10.65, 14.2], qr: [15.219, 29.871, 13.3, 13.3] }, { rotation: 270 });
		}
	},
	{
		name: 'every type white on black',
		async build() {
			await start('5509');
			await oneOfEach(7, UPRIGHT, { invert: true });
		}
	},
	{
		name: 'overlapping layers',
		async build() {
			await start('5497');
			shape('rect', [2.219, 2.377, 24.7, 19.3], { fill: true, radius: 0 });
			icon('star', [5.613, 4.119, 13.7, 13.7], { invert: true });
			await image(picture(8), [15.377, 9.713, 20.3, 15.225]);
			text('On top', [6.119, 17.633, 25.7, 8.9], { invert: true });
			shape('ellipse', [22.713, 3.219, 14.1, 14.1], { fill: true });
		}
	},
	{
		// Switched to the other orientation before anything was added.
		name: 'edited sideways, 40 × 30 upright',
		async build() {
			await start('5497');
			editor.setOrientation('portrait');
			text('Upright', [2.377, 1.913, 25.1, 7.3]);
			icon('leaf', [2.713, 11.219, 8.3, 8.3]);
			table([[cell('a'), cell('b', 'right')], [cell('c'), cell('d')]], [2.133, 22.619, 25.7, 14.9], { colWidths: [2, 1] });
			qr('sideways', [14.377, 9.733, 12.1, 12.1]);
		}
	},
	{
		name: 'edited sideways, 50 × 80 as landscape',
		async build() {
			await start('5512');
			editor.setOrientation('landscape');
			text('Landscape shelf label', [3.177, 2.619, 73.3, 13.7]);
			await image(picture(9), [4.133, 19.377, 24.7, 18.525]);
			table([[cell('SKU'), cell('Price', 'right')], [cell('0042'), cell('9.50', 'right')]], [31.219, 18.713, 44.9, 27.3], { size: 11 });
		}
	},
	{
		// Elements carry `turn` (where they were before the switch), and the design is at the switched size.
		name: 'orientation switched after designing',
		async build() {
			await start('5497');
			text('Switched', [3.177, 2.377, 33.7, 8.1]);
			text('Fixed', [3.619, 11.133, 15.3, 6.1], { fit: false, size: 13 });
			icon('anchor', [22.719, 12.377, 13.9, 13.9]);
			shape('line', [3.133, 19.219, 17.3, 2], { thickness: 0.9 });
			table([[cell('x'), cell('y')]], [3.377, 22.733, 17.1, 5.9], { size: 6, borderWidth: 0.4 });
			editor.setOrientation('portrait');
		}
	},
	{
		// Switched twice, then edited: one element is back where it was, another was moved since.
		name: 'orientation switched and back',
		async build() {
			await start('5497');
			text('There and back', [2.377, 2.133, 35.3, 9.7]);
			icon('repeat', [4.219, 14.613, 12.7, 12.7]);
			await image(picture(10), [19.713, 13.377, 17.3, 12.975]);
			editor.setOrientation('portrait');
			editor.setOrientation('landscape');
			editor.update(editor.elements[1].id, { x: 5.031, y: 13.219 });
		}
	},
	{
		name: 'square label, turned',
		async build() {
			await start('5499');
			text('Square', [3.377, 3.619, 32.7, 9.3]);
			editor.setOrientation('portrait');
			icon('package', [6.133, 15.219, 20.7, 20.7]);
		}
	},
	{
		name: 'round label',
		async build() {
			await start('5472');
			shape('ellipse', [2.377, 2.619, 47.1, 47.1], { thickness: 0.8 });
			icon('recycle', [15.713, 6.377, 20.3, 20.3]);
			text('Compost', [9.133, 29.219, 33.7, 10.1]);
		}
	},
	{
		name: 'small label, 20 × 10',
		async build() {
			await start('5488');
			icon('plug', [1.133, 1.619, 6.7, 6.7]);
			text('5 V / 2 A', [8.377, 2.219, 10.7, 5.3]);
		}
	},
	{
		// Same catalog id as the 120 mm roll label, but another length: it has to come from the file.
		name: 'roll label cut to 73 mm',
		async build() {
			await start('5560', (l) => withTapeLength(l, 73));
			text('Cut to length', [4.377, 5.133, 64.3, 16.7]);
			shape('line', [4.713, 25.619, 63.1, 2], { dashed: true });
			qr('roll', [27.219, 29.377, 17.3, 17.3]);
		}
	}
];
