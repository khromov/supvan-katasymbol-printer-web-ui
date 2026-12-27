// Round-trip test for template export and import: draw a design on the editor's stage, export it,
// import the file in a browser that has never seen the design, draw it again and compare the pixels.
//
// It runs the real app (Vite dev server, headless Chrome): the designs in scripts/roundtrip/cases.ts
// are built with the editor's store, the files are the ones the export downloads, the import reads
// those files, and the pixels come off the stage's own canvas. Each design is compared as printed
// dots, as the smooth preview, and as dots after switching the orientation (which uses the geometry
// elements remember). Everything runs twice: one file per template, and one file with all templates.
//
// Both drawings come from the same browser, so they have to be identical: a share of the label's
// pixels would not do as the limit, since a small icon is less than 1% of a label. To show that
// nothing slips through, the exported files are then damaged on purpose (an element dropped, moved by
// one dot, a setting lost) and every damaged file has to be noticed: drawn differently, or refused
// by the import when the damage took away something a design must have.
//
// Comparing a drawing with itself can't tell that both are wrong the same way. Images drawn white on
// black used to come out as solid black boxes, so those are also compared with the plain picture.
//
//   npx tsx scripts/test-roundtrip.ts                run the test (needs Google Chrome, or CHROME_PATH)
//   npx tsx scripts/test-roundtrip.ts --out <dir>    also write every drawing there as PNG
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer } from 'vite';
import { Chrome, type Page } from './roundtrip/chrome.ts';
import { LIMITS, LOOKALIKES, LOSSES, NO_LATIN, type TemplateFile } from './roundtrip/losses.ts';
import type * as InPage from './roundtrip/page.ts';

/** How a design looks, or why it can't be seen. */
type Result = InPage.Views | InPage.Stuck | Error;

/** The share of all pixels that a plain "99% match" rule would accept, for comparison only. */
const PLAIN_RULE = 99;

const root = path.join(import.meta.dirname, '..');
const outArg = process.argv.indexOf('--out');
const outDir = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'katasymbol-roundtrip-')));

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
	if (!ok) failures++;
}

// ---- Comparing drawings ----

interface Diff {
	/** Pixels that differ, of `total`. All of them when the sizes differ. */
	differ: number;
	total: number;
	/** Percentage of pixels that match. */
	match: number;
	/** Differing pixels as a percentage of the inked ones (in either drawing). */
	ofInk: number;
	size: string | null;
}

const pixels = (s: InPage.Shot) => new Uint32Array(new Uint8Array(zlib.inflateSync(Buffer.from(s.pixels, 'base64'))).buffer);
const WHITE = 0xffffffff;

function compare(a: InPage.Shot, b: InPage.Shot): Diff {
	const total = a.width * a.height;
	if (a.width !== b.width || a.height !== b.height) return { differ: total, total, match: 0, ofInk: 100, size: `${a.width}×${a.height} became ${b.width}×${b.height}` };
	const pa = pixels(a);
	const pb = pixels(b);
	let differ = 0;
	let ink = 0;
	for (let i = 0; i < total; i++) {
		if (pa[i] !== pb[i]) differ++;
		if (pa[i] !== WHITE || pb[i] !== WHITE) ink++;
	}
	return { differ, total, match: 100 - (differ / total) * 100, ofInk: ink ? (differ / ink) * 100 : 0, size: null };
}

/** The editor's labels print at 8 dots per mm. */
const DOTS_PER_MM = 8;

/**
 * Compare an image drawn white on black with the same image drawn plain, inside its box: every pixel
 * has to be white in one and inked in the other. Leaves out the box's outermost pixels, which it may
 * cover only in part. With `exact` (the size of a pixel is known exactly) the pixels just around the
 * picture also have to be the same in both. Returns what is wrong, or null.
 */
function notNegative(inverted: InPage.Shot, plain: InPage.Shot, perMm: number, box: { x: number; y: number; w: number; h: number }, exact: boolean): string | null {
	if (inverted.width !== plain.width || inverted.height !== plain.height) return `sizes differ: ${inverted.width}×${inverted.height} and ${plain.width}×${plain.height}`;
	const a = pixels(inverted);
	const b = pixels(plain);
	// Ink is dark and opaque (near black in the dots view, black in the smooth one); a pale grey isn't.
	const ink = (p: number) => p >>> 24 === 255 && (p & 0xff) < 128 && ((p >> 8) & 0xff) < 128 && ((p >> 16) & 0xff) < 128;
	let total = 0;
	let white = 0;
	let same = 0;
	let neither = 0;
	let outside = 0;
	// The box in pixels. A picture is drawn on the pixels whose centre lies in its box.
	const x0 = box.x * perMm;
	const x1 = (box.x + box.w) * perMm;
	const y0 = box.y * perMm;
	const y1 = (box.y + box.h) * perMm;
	// A few pixels around the box too, and only what is on the drawing: an index off it would land in another row.
	const AROUND = 3;
	for (let y = Math.max(0, Math.floor(y0) - AROUND); y < Math.min(inverted.height, Math.ceil(y1) + AROUND); y++) {
		for (let x = Math.max(0, Math.floor(x0) - AROUND); x < Math.min(inverted.width, Math.ceil(x1) + AROUND); x++) {
			const i = y * inverted.width + x;
			if (x + 0.5 < x0 || x + 0.5 > x1 || y + 0.5 < y0 || y + 0.5 > y1) {
				// Not part of the picture: turning it white on black must change nothing here. A black
				// box filled behind the picture did, as a line along edges that fall between pixels.
				// Only where `perMm` is exact; half a pixel off, an edge pixel would be taken for this.
				if (exact && a[i] !== b[i]) outside++;
				continue;
			}
			// The outermost pixels of the picture are left out, as before.
			if (x < Math.ceil(x0) + 1 || x >= Math.floor(x1) - 1 || y < Math.ceil(y0) + 1 || y >= Math.floor(y1) - 1) continue;
			total++;
			if (a[i] === WHITE) white++;
			if ((a[i] !== WHITE && !ink(a[i])) || (b[i] !== WHITE && !ink(b[i]))) neither++;
			else if ((a[i] === WHITE) === (b[i] === WHITE)) same++;
		}
	}
	if (!total) return 'none of its box is on the drawing';
	if (!white || white === total) return `one solid colour (${white} of ${total} px white)`;
	if (neither) return `${neither} of ${total} px are neither white nor ink`;
	if (outside) return `${outside} px changed outside the picture`;
	return same ? `not the negative (${same} of ${total} px as in the plain picture)` : null;
}

/** Inked pixels of a drawing inside a box given in mm. */
function inkIn(shot: InPage.Shot, perMm: number, box: { x: number; y: number; w: number; h: number }): number {
	const p = pixels(shot);
	let n = 0;
	for (let y = Math.max(0, Math.ceil(box.y * perMm)); y < Math.min(shot.height, Math.floor((box.y + box.h) * perMm)); y++)
		for (let x = Math.max(0, Math.ceil(box.x * perMm)); x < Math.min(shot.width, Math.floor((box.x + box.w) * perMm)); x++) if (p[y * shot.width + x] !== WHITE) n++;
	return n;
}

/** Inked pixels of a drawing that lie wholly outside a box given in mm. */
function inkOutside(shot: InPage.Shot, perMm: number, box: { x: number; y: number; w: number; h: number }): number {
	const p = pixels(shot);
	let n = 0;
	for (let i = 0; i < p.length; i++) {
		const x = i % shot.width;
		const y = Math.floor(i / shot.width);
		const outside = x + 1 <= box.x * perMm || x >= (box.x + box.w) * perMm || y + 1 <= box.y * perMm || y >= (box.y + box.h) * perMm;
		if (outside && p[i] !== WHITE) n++;
	}
	return n;
}

/** Separate patches of ink in a drawing; dots touching at a corner belong together. */
function patches(shot: InPage.Shot): number {
	const p = pixels(shot);
	const seen = new Uint8Array(p.length);
	let n = 0;
	for (let i = 0; i < p.length; i++) {
		if (p[i] === WHITE || seen[i]) continue;
		n++;
		seen[i] = 1;
		for (const todo = [i]; todo.length; ) {
			const at = todo.pop()!;
			const x = at % shot.width;
			for (let dx = -1; dx <= 1; dx++) {
				if (x + dx < 0 || x + dx >= shot.width) continue;
				for (const next of [at + dx - shot.width, at + dx, at + dx + shot.width]) {
					if (next < 0 || next >= p.length || seen[next] || p[next] === WHITE) continue;
					seen[next] = 1;
					todo.push(next);
				}
			}
		}
	}
	return n;
}

/** Rounded down, so that only identical drawings read 100%. */
const percent = (v: number) => `${(Math.floor(v * 1000) / 1000).toFixed(3)}%`;
const describe = (d: Diff) => d.size ?? `${percent(d.match)} (${d.differ} of ${d.total} px differ${d.differ ? `, ${d.ofInk.toFixed(1)}% of the ink` : ''})`;

function png(s: InPage.Shot): Buffer {
	const raw = zlib.inflateSync(Buffer.from(s.pixels, 'base64'));
	const rows = Array.from({ length: s.height }, (_, y) => Buffer.concat([Buffer.of(0), raw.subarray(y * s.width * 4, (y + 1) * s.width * 4)]));
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(zlib.crc32(body), body.length + 4);
		return out;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(s.width, 0);
	head.writeUInt32BE(s.height, 4);
	head.set([8, 6, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const VIEWS = ['dots', 'smooth', 'switched'] as const;

function writePngs(result: Result, name: string, when: string) {
	if (!outDir) return;
	fs.mkdirSync(outDir, { recursive: true });
	for (const view of VIEWS) {
		const s = (result as Partial<InPage.Views>)[view];
		if (s) fs.writeFileSync(path.join(outDir, `${name.replace(/[^\w]+/g, '-')}.${view}.${when}.png`), png(s));
	}
}

/** Compare every view of a case; true when all are identical. */
function checkCase(name: string, before: Result, after: Result, errors: string[]): boolean {
	const fail = (why: string) => (check(name, false, why), false);
	if (before instanceof Error || 'stuck' in before) return fail(`the editor couldn't draw the design in the first place${before instanceof Error ? ` (${before.message})` : ''}`);
	if (after instanceof Error) return fail(after.message);
	if ('stuck' in after) {
		const d = compare(before.dots, after.dots);
		return fail(`the stage never drew the imported design, it still shows ${d.size ? 'the one before it' : `something else: dots ${describe(d)}`}`);
	}
	const diffs = VIEWS.map((view) => ({ view, d: compare(before[view], after[view]) }));
	const same = diffs.every(({ d }) => !d.differ) && !errors.length;
	check(name.padEnd(38), same, [...diffs.map(({ view, d }) => `${view} ${describe(d)}`), ...errors.map((e) => `page error: ${e}`)].join(', '));
	return same;
}

// ---- The run ----

async function main() {
	// The project's own config serves HTTPS with a self-signed certificate, which headless Chrome refuses.
	const server = await createServer({
		configFile: false,
		root,
		base: './',
		plugins: [svelte()],
		cacheDir: path.join(tmp, 'vite'),
		logLevel: 'error',
		server: { host: '127.0.0.1', port: 5175, hmr: false, watch: null, fs: { allow: [root, tmp] } }
	});
	try {
		await server.listen();
		const chrome = new Chrome(tmp);
		try {
			await run(chrome, `${server.resolvedUrls!.local[0]}?studio`);
		} finally {
			await chrome.close();
		}
	} finally {
		await server.close();
	}
}

/** Open the app and load scripts/roundtrip/page.ts into it. */
async function openApp(chrome: Chrome, url: string) {
	const page = await chrome.open(url);
	await page.evaluate(`import('/scripts/roundtrip/page.ts').then((m) => (window.roundtrip = m).ready())`);
	return page;
}

/** Call an exported function of scripts/roundtrip/page.ts in the page. */
function call<K extends keyof typeof InPage>(page: Page, fn: K, ...args: Parameters<(typeof InPage)[K]>) {
	return page.evaluate<Awaited<ReturnType<(typeof InPage)[K]>>>(`window.roundtrip.${fn}(...${JSON.stringify(args)})`);
}

/** Turns a failure in the page into a result, so that one bad file doesn't end the run. */
const attempt = (result: Promise<Result>): Promise<Result> => result.catch((e: Error) => e);

async function run(chrome: Chrome, url: string) {
	const source = await openApp(chrome, url);
	const names = await call(source, 'caseNames');

	console.log('One template per file, each opened in a new browser profile');
	const exported = new Map<string, { file: string; text: string; before: Result; page: Page; survived: boolean }>();
	for (const name of names) {
		const { result: before, fileName, text } = await source.download(() => attempt(call(source, 'exportCase', name)));
		writePngs(before, name, '1-before');
		const page = await openApp(chrome, url);
		const after = await attempt(call(page, 'importOne', text, fileName));
		writePngs(after, name, '2-imported');
		exported.set(name, { file: fileName, text, before, page, survived: checkCase(name, before, after, page.errors) });
	}
	check('no errors while designing and exporting', !source.errors.length, source.errors.join(', '));

	console.log('\nAll templates in one file, imported into a new browser profile and opened one by one');
	{
		const { fileName, text } = await source.download(() => call(source, 'exportAll'));
		const page = await openApp(chrome, url);
		const added = await call(page, 'importAll', text, fileName);
		check('every template is in the list', names.every((n) => added.includes(n)) && added.length === names.length, `${added.length} of ${names.length}`);
		for (const name of names) {
			page.errors.length = 0;
			const after = await attempt(call(page, 'openTemplate', name));
			writePngs(after, name, '3-from-all');
			checkCase(name, exported.get(name)!.before, after, page.errors);
		}
		await page.close();
	}

	const usable = names.filter((n) => exported.get(n)!.survived);

	console.log('\nImages white on black, which must be the negative of the plain picture');
	for (const name of usable) {
		const { file, text, before, page } = exported.get(name)!;
		const data = JSON.parse(text) as TemplateFile;
		const images = data.elements.filter((el) => el.type === 'image' && el.invert);
		if (!images.length) continue;
		for (const el of images) delete el.invert;
		const plain = await attempt(call(page, 'importOne', JSON.stringify(data), file));
		if (plain instanceof Error || 'stuck' in plain) {
			check(name, false, `the plain picture wasn't drawn${plain instanceof Error ? ` (${plain.message})` : ''}`);
			continue;
		}
		const wrong: string[] = [];
		for (const view of ['dots', 'smooth'] as const) {
			const inverted = (before as InPage.Views)[view];
			const perMm = (inverted.width / plain.dots.width) * DOTS_PER_MM;
			images.forEach((el, i) => {
				// The dots are 8 to the mm exactly; the smooth view's scale is only known from its rounded size.
				const why = notNegative(inverted, plain[view], perMm, el, view === 'dots');
				if (why) wrong.push(`${view}, image ${i + 1}: ${why}`);
			});
		}
		check(name.padEnd(38), !wrong.length, wrong.join('; ') || `${images.length} of ${images.length} in dots and smooth`);
	}

	/** The dots of one element alone on the label of a case, black on white; or why it wasn't drawn. */
	const drawAlone = async (name: string, el: TemplateFile['elements'][number]): Promise<InPage.Shot | string> => {
		const { file, text, page } = exported.get(name)!;
		const alone = await attempt(call(page, 'importOne', JSON.stringify({ ...JSON.parse(text), elements: [{ ...el, invert: undefined }] }), file));
		return alone instanceof Error ? alone.message : 'stuck' in alone ? 'the stage never drew it' : alone.dots;
	};

	console.log('\nTilted and curved text fitted to its box, which must not reach outside it');
	for (const name of usable) {
		const data = JSON.parse(exported.get(name)!.text) as TemplateFile;
		const shaped = data.elements.filter((el) => el.type === 'text' && el.fit && (el.tilt || el.path));
		if (!shaped.length) continue;
		const wrong: string[] = [];
		for (const el of shaped) {
			// Alone, so that all the ink on the label is this text's.
			const dots = await drawAlone(name, el);
			if (typeof dots === 'string') {
				wrong.push(`"${el.text}" wasn't drawn (${dots})`);
				continue;
			}
			const outside = inkOutside(dots, DOTS_PER_MM, el);
			if (outside) wrong.push(`"${el.text}" has ${outside} dots outside its box`);
			if (!inkIn(dots, DOTS_PER_MM, el)) wrong.push(`"${el.text}" has no ink`);
		}
		check(name.padEnd(38), !wrong.length, wrong.join('; ') || `${shaped.length} of ${shaped.length} inside`);
	}

	// Nor can it see these two: text smaller than it could be, and letters torn apart by the curve.
	if (usable.includes(LIMITS)) {
		const [, wrapped, hebrew] = (JSON.parse(exported.get(LIMITS)!.text) as TemplateFile).elements;
		const ours = await drawAlone(LIMITS, wrapped);
		const byHand = await drawAlone(LIMITS, { ...wrapped, text: 'Steep\nwords that\nwrap' });
		if (typeof ours === 'string' || typeof byHand === 'string') check('tilted text is broken where it gets largest', false, 'not drawn');
		else {
			const [a, b] = [ours, byHand].map((s) => inkIn(s, DOTS_PER_MM, wrapped));
			check('tilted text is broken where it gets largest', a >= b * 0.98, `${a} dots of ink, ${b} with the best breaks typed in`);
		}
		const word = await drawAlone(LIMITS, hebrew);
		const parts = typeof word === 'string' ? 0 : patches(word);
		check('letters on a tight curve stay whole', parts === 4, `${parts} patches of ink for 4 Hebrew letters`);
	} else check(LIMITS, false, 'not drawn');

	// Nor this: both sides are drawn alike when neither has loaded all of a font.
	console.log('\nText drawn before anything else has loaded its fonts, which must look as it does later');
	if (exported.has(NO_LATIN)) {
		const { text } = exported.get(NO_LATIN)!;
		const page = await openApp(chrome, url);
		const differ = await call(page, 'fontDiffs', text);
		await page.close();
		const { elements } = JSON.parse(text) as TemplateFile;
		const wrong = differ.flatMap((n, i) => (n ? [`${elements[i].type} in ${elements[i].font}: ${n} dots differ`] : []));
		check(NO_LATIN.padEnd(38), !wrong.length && differ.length > 0, wrong.join('; ') || `${differ.length} of ${differ.length} the same`);
	} else check(NO_LATIN, false, 'not exported');

	// The round trip can't see this one: a picture drawn as another one is drawn so on both sides.
	console.log('\nPictures whose data is alike at both ends, which must not be drawn as each other');
	if (usable.includes(LOOKALIKES)) {
		const { text, before } = exported.get(LOOKALIKES)!;
		const [narrow, wide] = (JSON.parse(text) as TemplateFile).elements;
		const dots = (before as InPage.Views).dots;
		const a = inkIn(dots, DOTS_PER_MM, narrow);
		const b = inkIn(dots, DOTS_PER_MM, wide);
		check(LOOKALIKES.padEnd(38), b > a * 2, `${a} and ${b} dots of ink, for a bar a fifth as wide as the other's`);
	} else check(LOOKALIKES.padEnd(38), false, 'not drawn');

	console.log('\nDamaged files, which must not match');
	for (const n of names) if (!usable.includes(n)) console.log(`skip ${n}: its undamaged file doesn't match either`);

	/** Import a damaged copy of a case's file; how much its drawing differs. */
	const damaged = async (name: string, damage: (t: TemplateFile) => void, switchToo = false): Promise<Diff> => {
		const { file, text, before, page } = exported.get(name)!;
		const data = JSON.parse(text);
		damage(data);
		const after = await call(page, 'importDamaged', JSON.stringify(data), file, switchToo);
		const wanted = before as InPage.Views;
		if ('refused' in after) {
			// The app wouldn't open the file at all, which is noticing it as plainly as can be.
			const total = wanted.dots.width * wanted.dots.height;
			return { differ: total, total, match: 0, ofInk: 100, size: `refused: ${after.refused}` };
		}
		const dots = compare(wanted.dots, after.dots);
		return dots.differ || !after.switched ? dots : compare(wanted.switched, after.switched);
	};

	{
		// The pages have been used by now, so make sure that what follows is down to the damage.
		const changed: string[] = [];
		for (const name of usable) if ((await damaged(name, () => {}, true)).differ) changed.push(name);
		check('the same files, undamaged, still match', usable.length > 0 && !changed.length, changed.join(', ') || `${usable.length} files`);
	}
	const sweeps: { what: string; damage(t: TemplateFile, i: number): void }[] = [
		{ what: 'dropped', damage: (t, i) => void t.elements.splice(i, 1) },
		{ what: 'moved one dot (0.125 mm) right', damage: (t, i) => void (t.elements[i].x += 0.125) },
		{ what: 'moved one dot (0.125 mm) down', damage: (t, i) => void (t.elements[i].y += 0.125) }
	];
	for (const { what, damage } of sweeps) {
		const all: { where: string; d: Diff }[] = [];
		for (const name of usable) {
			const { elements } = JSON.parse(exported.get(name)!.text) as TemplateFile;
			for (let i = 0; i < elements.length; i++) all.push({ where: `${elements[i].type} ${i + 1} in "${name}"`, d: await damaged(name, (t) => damage(t, i)) });
		}
		if (!all.length) {
			check(`each element ${what}`, false, 'no usable file to damage');
			continue;
		}
		const missed = all.filter(({ d }) => !d.differ);
		const smallest = all.reduce((a, b) => (b.d.differ < a.d.differ ? b : a));
		const passable = all.filter(({ d }) => d.match >= PLAIN_RULE).length;
		check(
			`each element ${what}`,
			!missed.length,
			missed.length
				? `not noticed: ${missed.map((m) => m.where).join(', ')}`
				: `${all.length} of ${all.length} noticed; smallest change ${smallest.d.differ} px, ${smallest.where}; ${passable} would pass a plain ${PLAIN_RULE}% rule`
		);
	}
	for (const { name, what, damage } of LOSSES) {
		if (!usable.includes(name)) continue;
		const d = await damaged(name, damage, true);
		check(`${what} (${name})`, d.differ > 0, d.differ ? describe(d) : 'not noticed');
	}
}

const cleanUp = () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
process.on('SIGINT', () => (cleanUp(), process.exit(130)));
const started = performance.now();
try {
	await main();
} catch (e) {
	console.error(e);
	failures++;
} finally {
	cleanUp();
}
if (outDir) console.log(`\nDrawings are in ${outDir}`);
console.log(`${failures ? `\n${failures} failed` : '\nall passed'} in ${((performance.now() - started) / 1000).toFixed(0)} s`);
process.exit(failures ? 1 : 0);
