// Virtual tests for the G series driver's page geometry.
//
// A design is drawn at the printer's resolution, so the driver only has to cut the label's padding
// off: every dot of the design inside the padding has to print once, next to its neighbours. That
// is easy at 8 dots/mm, where the size of every catalog label is a whole number of dots. At
// 11.8 dots/mm (G25, G28 and siblings) hardly any is, and scaling by the leftover fraction prints a
// column or row twice, which makes one bar of a bar code too wide.
//
// The driver's output at 8 dots/mm is the official encoder's. The digest below was taken from it
// before the other resolution was fixed, so that such changes can't alter it unnoticed.
//
//   npx tsx scripts/test-g.ts
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { customLabel, toLabelSpec, withTapeLength } from '../src/lib/catalog/index.ts';
import { encodeGPage, G_MODELS, G_SIGN_LABELS, G_WRAP_LABELS, gCanvas, gRaster } from '../src/lib/printer/families/g.ts';
import LZMA from '../src/lib/printer/lzma.js';
import type { Bitmap, LabelSpec } from '../src/lib/printer/types.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `: ${detail}` : ''}`);
	if (!ok) failures++;
}

const catalog: LabelSpec[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../src/lib/catalog/g.json'), 'utf8')).map(toLabelSpec);
const roll = catalog.find((l) => l.paperType === 0)!;
/** Every catalog label, plus lengths of tape and custom sizes that come to other fractions of a dot. */
const LABELS = [
	...catalog,
	...[10, 33, 50, 71, 100].map((mm) => ({ ...withTapeLength(roll, mm), id: `${roll.id} at ${mm} mm` })),
	...[[30, 12], [41, 13], [57.5, 14.5], [23.3, 17.7]].map(([l, w]) => customLabel(l, w, 'g'))
];

/** The page the app hands to the driver: the whole label, padding included (GDriver.canvasSize). */
function page(label: LabelSpec, dpmm: number, dot: (x: number, y: number) => number): Bitmap {
	const width = Math.round(label.lengthMm * dpmm);
	const height = Math.round(label.widthMm * dpmm);
	const data = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = dot(x, y);
	return { width, height, data };
}

/** Whole dots in `mm`, leaving out float noise. */
const dots = (mm: number, dpmm: number) => Math.floor(mm * dpmm + 1e-6);

/** Why `label` doesn't print dot for dot, or null when it does. */
function distortion(label: LabelSpec, dpmm: number, headDots: number): string | null {
	const o = { dpmm, headDots, signLabel: G_SIGN_LABELS.has(label.id) };
	// Dots numbered along one axis (from 1, 0 is blank) instead of black and white: the numbers come out where the dots do.
	const M = 251;
	const raster = (dot: (x: number, y: number) => number) => gRaster(gCanvas(page(label, dpmm, dot), label, o), label, o);
	const xs = raster((x) => (x % M) + 1);
	const ys = raster((_, y) => (y % M) + 1);
	const { rows, cols } = xs;
	const wrap = G_WRAP_LABELS.has(label.id);
	// Along the tape and across the head; a wrap label is turned, so there its height runs along the tape and its width up the head.
	const [along, across] = wrap ? [ys, xs] : [xs, ys];
	const down = wrap ? M - 1 : 1;
	let printed = 0;
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const i = r * cols + c;
			if (!xs.data[i]) continue;
			printed++;
			const next = (g: typeof xs, j: number) => (g.data[j] - g.data[i] + M) % M;
			if (c + 1 < cols && xs.data[i + 1] && (next(along, i + 1) !== 1 || next(across, i + 1) !== 0)) return `column ${c + 1} isn't the one next to column ${c}`;
			if (r + 1 < rows && xs.data[i + cols] && (next(across, i + cols) !== down || next(along, i + cols) !== 0)) return `row ${r + 1} isn't the one next to row ${r}`;
		}
	}
	const p = label.padding;
	const inside = [dots(label.lengthMm - p.left - p.right, dpmm), dots(label.widthMm - p.top - p.bottom, dpmm)];
	const [length, width] = wrap ? inside.reverse() : inside;
	const expected = length * Math.min(width, headDots);
	return printed === expected || width > headDots ? null : `${printed} dots print instead of ${expected}`;
}

for (const [dpmm, heads] of [[8, [96, 176]], [11.8, [246, 288]]] as const) {
	for (const headDots of heads) {
		const bad = LABELS.flatMap((l) => {
			const why = distortion(l, dpmm, headDots);
			return why ? [`${l.id} (${l.lengthMm} × ${l.widthMm} mm): ${why}`] : [];
		});
		check(`${LABELS.length} labels print dot for dot at ${dpmm} dots/mm, ${headDots}-dot head`, !bad.length, `${bad.length} don't, e.g. ${bad[0]}`);
	}
}

// ---- What is sent ----

/** Deterministic noise. */
function noise(seed: number) {
	let s = seed;
	return () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 28 < 5 ? 1 : 0);
}

function encode(label: LabelSpec, dpmm: number, headDots: number, bufLength: number, p: Bitmap) {
	return encodeGPage(p, label, { dpmm, headDots, bufLength, density: 4, printEnd: true, signLabel: G_SIGN_LABELS.has(label.id) });
}

// The streams, unpacked like the printer does, hold the design inside the padding.
const g25 = G_MODELS[8344];
for (const label of [catalog.find((l) => l.lengthMm === 22)!, catalog.find((l) => l.id === '118063')!, customLabel(41, 13, 'g')]) {
	const p = page(label, g25.dpmm, noise(7));
	const sent = encode(label, g25.dpmm, g25.headDots, g25.bufLength, p);
	const columns: Uint8Array[] = [];
	for (const chunk of sent.chunks) {
		const buf = Uint8Array.from(LZMA.decompress(Array.from(chunk)) as number[], (b) => b & 0xff);
		const n = buf[4] + (buf[5] << 8);
		for (let c = 0; c < n; c++) columns.push(buf.subarray(14 + c * buf[6], 14 + (c + 1) * buf[6]));
	}
	// The first dot whose centre is past the padding.
	const x0 = Math.floor(label.padding.left * g25.dpmm + 0.5);
	const y0 = Math.floor(label.padding.top * g25.dpmm + 0.5);
	const height = dots(label.widthMm - label.padding.top - label.padding.bottom, g25.dpmm);
	let wrong = 0;
	columns.forEach((col, c) => {
		for (let r = 0; r < col.length * 8; r++) {
			const want = r < height ? p.data[(y0 + r) * p.width + x0 + c] : 0;
			if (((col[r >> 3] >> (r & 7)) & 1) !== want) wrong++;
		}
	});
	const length = dots(label.lengthMm - label.padding.left - label.padding.right, g25.dpmm);
	check(`G25 is sent ${label.lengthMm} × ${label.widthMm} mm as designed`, !wrong && columns.length === length, `${wrong} wrong dots, ${columns.length} columns instead of ${length}`);
}

const digest = createHash('sha256');
for (const label of catalog) for (const b of encode(label, 8, 96, 4000, page(label, 8, noise(3))).buffers) digest.update(b);
const BEFORE = '6706b0f07c238fea1e1a9adfc343f4f99d2393a8a1f1d5b0e58845d900252345';
const got = digest.digest('hex');
check('the output at 8 dots/mm is unchanged', got === BEFORE, got);

console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);
