// Bar code test: render bar codes with the app's own code, exactly as they are sent to a printer, and
// read the dots back with ZXing-C++ (zxing-wasm), which shares nothing with the encoder (JsBarcode).
//
// It runs the real renderer in headless Chrome. Every format is printed at several module widths, dot
// densities, positions off the dot grid and in all four rotations. Each print has to be read as the
// format and content that were asked for, and its bars are measured: every one a whole number of
// modules, with clear space on both sides inside the box. Content a format can't hold and boxes too
// narrow for a code must leave the label blank and come with an explanation.
//
//   npx tsx scripts/test-barcodes.ts                run the test (needs Google Chrome, or CHROME_PATH)
//   npx tsx scripts/test-barcodes.ts --out <dir>    also write a print of every format there as PBM
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer } from 'vite';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import type { LabelSpec } from '../src/lib/printer/types.ts';
import { toLabelSpec } from '../src/lib/catalog/index.ts';
import { gCanvas, gRaster } from '../src/lib/printer/families/g.ts';
import { composeSpCanvas } from '../src/lib/printer/families/sp.ts';
import { t5080Raster } from '../src/lib/printer/families/t5080.ts';
import type { Grid } from '../src/lib/printer/bitmap.ts';
import type * as InPage from './barcodes/page.ts';
import { Chrome, type Page } from './roundtrip/chrome.ts';

type Format = InPage.Job['format'];
type Rotation = 0 | 90 | 180 | 270;
const ROTATIONS: Rotation[] = [0, 90, 180, 270];

const root = path.join(import.meta.dirname, '..');
const outArg = process.argv.indexOf('--out');
const outDir = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'katasymbol-barcodes-')));

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
	if (!ok) failures++;
}

// ---- What is printed, and what has to be read ----

/** `reads` is what a scanner has to report, where that isn't the content as typed. */
const CODES: Record<Format, { zxing: string; codes: { value: string; reads?: string }[] }> = {
	code128: {
		zxing: 'Code128',
		codes: [{ value: '12345678' }, { value: 'Ab-3' }, { value: 'SN 0042/a~{x}' }, { value: '12345' }, { value: 'LOT2024120199B' }, { value: 'https://example.com/i/7' }, { value: '  padded ', reads: 'padded' }]
	},
	ean13: { zxing: 'EAN13', codes: [{ value: '4006381333931' }, { value: '978014300723', reads: '9780143007234' }, { value: '0 012345 678905', reads: '0012345678905' }] },
	ean8: { zxing: 'EAN8', codes: [{ value: '96385074' }, { value: '5512345', reads: '55123457' }] },
	// The bars of a UPC-A are those of the EAN-13 with a 0 in front, so that is how it is reported.
	upca: { zxing: 'EAN13', codes: [{ value: '036000291452', reads: '0036000291452' }, { value: '72527273070', reads: '0725272730706' }] },
	code39: { zxing: 'Code39', codes: [{ value: 'CODE-39' }, { value: 'A1 $/+%.' }, { value: 'low case', reads: 'LOW CASE' }] },
	itf: { zxing: 'ITF', codes: [{ value: '12345678' }, { value: '003141592653' }] },
	itf14: { zxing: 'ITF', codes: [{ value: '15400141288763' }, { value: '0001234560001', reads: '00012345600012' }] },
	codabar: { zxing: 'Codabar', codes: [{ value: '40156', reads: 'A40156A' }, { value: 'b31-$:/.+7d', reads: 'B31-$:/.+7D' }] }
};

/** Content a format can't hold, and a part of the explanation it has to come with. */
const INVALID: [Format, string, RegExp][] = [
	['code128', '', /Type what/],
	['code128', '   ', /Type what/],
	['code128', 'Größe', /can't hold “ö”, “ß”/],
	// JsBarcode uses these letters for its own control codes, and would encode something else.
	['code128', 'CAFÉ', /can't hold “É”/],
	['code128', 'A\nB', /invisible characters/],
	['ean13', '4006381333930', /is 0 but should be 1/],
	['ean13', '40063813339', /needs 12 digits, or 13/],
	['ean13', '40063813339312', /needs 12 digits, or 13/],
	['ean13', '40063813339X1', /only hold digits, not “X”/],
	['ean8', '96385075', /is 5 but should be 4/],
	['ean8', '123456', /needs 7 digits, or 8/],
	['upca', '036000291453', /is 3 but should be 2/],
	['upca', '4006381333931', /needs 11 digits, or 12/],
	['code39', 'A*B', /can't hold “\*”/],
	['code39', 'A_B', /can't hold “_”/],
	// These become plain letters in capitals: SS and FI.
	['code39', 'Straße', /can't hold “ß”/],
	['code39', 'ﬁle', /can't hold “ﬁ”/],
	['itf', '123', /even number/],
	['itf', '12a4', /only hold digits/],
	['itf14', '15400141288764', /is 4 but should be 3/],
	['codabar', 'A123', /both a start and a stop/],
	['codabar', '12E4', /can't hold “E”/],
	['codabar', 'AB', /between the start and stop/]
];

/** The densities of the supported printers. */
const DENSITIES = [8, 11.3, 11.8];

/** A label with a box for a code of `modules` modules, `dots` dots each, off the dot grid, at `rotation`. */
function place(modules: number, dots: number, dpmm: number, rotation: Rotation, nudge: number): Pick<InPage.Job, 'label' | 'box' | 'dpmm' | 'patch'> {
	// One dot more than the code takes, which is the least the app asks for.
	const long = (modules * dots + 1) / dpmm;
	const high = 9.37;
	const quarter = rotation === 90 || rotation === 270;
	const [w, h] = quarter ? [high, long] : [long, high];
	return { label: [w + 5, h + 5], box: [2.13 + nudge, 2.41 + nudge, w, h], dpmm, patch: { rotation } };
}

// ---- Reading prints ----

/** Turn the dots so that the code reads left to right, as rows of '0' and '1'. */
function upright(p: InPage.Printed, rotation: Rotation): string[] {
	const at = (x: number, y: number) => p.dots[y * p.width + x];
	const [w, h] = rotation === 90 || rotation === 270 ? [p.height, p.width] : [p.width, p.height];
	const pick: Record<Rotation, (x: number, y: number) => string> = {
		0: (x, y) => at(x, y),
		90: (x, y) => at(p.width - 1 - y, x),
		180: (x, y) => at(p.width - 1 - x, p.height - 1 - y),
		270: (x, y) => at(y, p.height - 1 - x)
	};
	return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => pick[rotation](x, y)).join(''));
}

/** Measure the bars in a print; what is wrong with them, or null. */
function measure(p: InPage.Printed, job: InPage.Job): string | null {
	const rotation = (job.patch?.rotation ?? 0) as Rotation;
	const rows = upright(p, rotation);
	const inked = rows.findIndex((r) => r.includes('1'));
	if (inked < 0) return 'nothing printed';
	// A row through the upper half of the bars, above all text.
	const row = rows[inked + 5];
	const start = row.indexOf('1');
	const bars = row.slice(start, row.lastIndexOf('1') + 1);
	const wanted = p.bars!.replace(/./g, (c) => c.repeat(p.module!));
	if (bars !== wanted) return `bars are not even: ${bars.slice(0, 40)}… instead of ${wanted.slice(0, 40)}…`;
	// All rows alike down to where the text can start, a bit over a third up from the bottom.
	const high = rotation === 90 || rotation === 270 ? job.box[2] : job.box[3];
	const odd = rows.slice(inked, inked + Math.floor(high * job.dpmm * 0.6)).findIndex((r) => r !== row);
	if (odd >= 0) return `row ${odd} of the bars differs from the others`;
	// The clear space the format asks for, inside the box.
	const [x, y, w, h] = job.box.map((v) => v * job.dpmm);
	const from = { 0: x, 90: y, 180: p.width - x - w, 270: p.height - y - h }[rotation];
	const to = from + (rotation === 90 || rotation === 270 ? h : w);
	const first = start - p.lead! * p.module!;
	const last = first + p.modules! * p.module!;
	if (first < from - 1e-6 || last > to + 1e-6) return `clear space ${first}..${last} sticks out of the box ${from.toFixed(2)}..${to.toFixed(2)}`;
	// And nothing at all printed outside the box.
	const [cx, cy] = [Math.floor(x), Math.floor(y)];
	for (let i = 0; i < p.dots.length; i++) {
		if (p.dots[i] !== '1') continue;
		const [px, py] = [i % p.width, Math.floor(i / p.width)];
		if (px < cx || py < cy || px >= Math.ceil(x + w) || py >= Math.ceil(y + h)) return `ink outside the box at ${px},${py}`;
	}
	return null;
}

const OPTIONS: ReaderOptions = {
	// Everything common, so that a code can also be mistaken for another format. Plain Code 39: in its
	// "full ASCII" extension, which is a setting of the scanner, a pair like +A stands for a small letter.
	formats: ['Codabar', 'Code39Std', 'Code93', 'Code128', 'ITF', 'DataBar', 'EAN13', 'EAN8', 'UPCA', 'UPCE'],
	tryHarder: true,
	tryRotate: true,
	tryInvert: false,
	tryDownscale: false,
	isPure: false,
	maxNumberOfSymbols: 4
};

async function read(p: Pick<InPage.Printed, 'width' | 'height' | 'dots'>): Promise<{ format: string; text: string }[]> {
	const data = new Uint8ClampedArray(p.width * p.height * 4).fill(255);
	for (let i = 0; i < p.dots.length; i++) if (p.dots[i] === '1') data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 0;
	const found = await readBarcodes({ data, width: p.width, height: p.height, colorSpace: 'srgb' } as ImageData, OPTIONS);
	return found.filter((f) => f.isValid).map((f) => ({ format: f.format, text: f.text }));
}

function save(name: string, p: InPage.Printed) {
	if (!outDir) return;
	fs.mkdirSync(outDir, { recursive: true });
	fs.writeFileSync(path.join(outDir, `${name}.pbm`), `P1\n${p.width} ${p.height}\n${p.dots.replace(/.{64}/g, '$&\n')}\n`);
}

// ---- The run ----

async function main() {
	const require = createRequire(import.meta.url);
	// By default the library downloads this file.
	await prepareZXingModule({ overrides: { wasmBinary: fs.readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm')).buffer as ArrayBuffer }, fireImmediately: true });
	const server = await createServer({
		configFile: false,
		root,
		base: './',
		plugins: [svelte()],
		cacheDir: path.join(tmp, 'vite'),
		logLevel: 'error',
		server: { host: '127.0.0.1', port: 5177, hmr: false, watch: null, fs: { allow: [root, tmp] } }
	});
	try {
		await server.listen();
		const chrome = new Chrome(tmp);
		try {
			const page = await chrome.open(`${server.resolvedUrls!.local[0]}?studio`);
			await page.evaluate(`import('/scripts/barcodes/page.ts').then((m) => void (window.barcodes = m))`);
			await run(page);
			check('no errors in the page', !page.errors.length, page.errors.join(', '));
		} finally {
			await chrome.close();
		}
	} finally {
		await server.close();
	}
}

async function run(page: Page) {
	const print = (job: InPage.Job) => page.evaluate<InPage.Printed>(`window.barcodes.print(${JSON.stringify(job)})`);

	/** Print a code and read it back; what went wrong, or null. */
	async function roundTrip(format: Format, value: string, reads: string, where: ReturnType<typeof place>, dots: number): Promise<string | null> {
		const job = { format, value, ...where };
		const p = await print(job);
		if (p.error) return `refused: ${p.error}`;
		if (p.module !== dots) return `${p.module} dots per module instead of ${dots}`;
		const uneven = measure(p, job);
		if (uneven) return uneven;
		const found = await read(p);
		if (found.length !== 1) return found.length ? `read as ${JSON.stringify(found)}` : 'not read';
		const [{ format: as, text }] = found;
		if (text !== reads) return `read as "${text}"`;
		return as.startsWith(CODES[format].zxing) ? null : `read as ${as}`;
	}

	/** Modules of a code, clear space included. */
	async function modulesOf(format: Format, value: string) {
		const p = await print({ format, value, label: [400, 20], box: [1, 1, 398, 10], dpmm: 8 });
		if (!p.modules) throw new Error(`${format} ${value}: ${p.error}`);
		return p.modules;
	}

	console.log('Printed dots, read back with ZXing-C++');
	for (const [format, { codes }] of Object.entries(CODES) as [Format, (typeof CODES)[Format]][]) {
		let prints = 0;
		const wrong: string[] = [];
		for (const { value, reads = value } of codes) {
			const modules = await modulesOf(format, value);
			for (const dpmm of DENSITIES)
				for (const dots of [1, 2, 3, 4])
					for (const rotation of ROTATIONS)
						for (const nudge of [0, 0.061]) {
							const why = await roundTrip(format, value, reads, place(modules, dots, dpmm, rotation, nudge), dots);
							prints++;
							if (why) wrong.push(`"${value}" ${dots} dots at ${dpmm}/mm, ${rotation}°, +${nudge}: ${why}`);
						}
		}
		check(format.padEnd(9), !wrong.length, wrong.length ? `${wrong.length} of ${prints} wrong\n       ${wrong.slice(0, 6).join('\n       ')}` : `${prints} prints read back, bars even, clear space inside the box`);
		const value = codes[0].value;
		save(format, await print({ format, value, ...place(await modulesOf(format, value), 2, 8, 0, 0) }));
	}

	console.log('\nWithout text, and content made up at random');
	{
		const wrong: string[] = [];
		const formats = Object.keys(CODES) as Format[];
		for (const format of formats) {
			const { value, reads = value } = CODES[format].codes[0];
			const where = place(await modulesOf(format, value), 2, 8, 0, 0);
			where.patch = { ...where.patch, showText: false };
			const p = await print({ format, value, ...where });
			const rows = upright(p, 0).filter((r) => r.includes('1'));
			if (new Set(rows).size !== 1) wrong.push(`${format}: something other than bars`);
			if (rows.length < Math.floor(9.37 * 8) - 1) wrong.push(`${format}: bars don't fill the box`);
			const why = await roundTrip(format, value, reads, where, 2);
			if (why) wrong.push(`${format}: ${why}`);
		}
		check('bars alone, over the full height', !wrong.length, wrong.join('; ') || `${formats.length} formats`);
	}
	{
		// The same numbers in every run, so that a failure can be repeated.
		let seed = 20241227;
		const random = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 8) % n;
		const pick = (chars: string, min: number, max: number) => Array.from({ length: min + random(max - min + 1) }, () => chars[random(chars.length)]).join('');
		const DIGITS = '0123456789';
		const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
		const makers: Record<string, () => [Format, string]> = {
			// Letters and runs of digits mixed, which is what makes Code 128 switch its code sets.
			'code128, mixed': () => ['code128', Array.from({ length: 1 + random(4) }, () => (random(2) ? pick(DIGITS, 1, 7) : pick(ascii, 1, 5))).join('')],
			ean13: () => ['ean13', pick(DIGITS, 12, 12)],
			ean8: () => ['ean8', pick(DIGITS, 7, 7)],
			upca: () => ['upca', pick(DIGITS, 11, 11)],
			code39: () => ['code39', pick(`${DIGITS}ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%`, 2, 12)],
			itf14: () => ['itf14', pick(DIGITS, 13, 13)],
			codabar: () => ['codabar', `${pick('ABCD', 1, 1)}${pick(`${DIGITS}-$:/.+`, 3, 12)}${pick('ABCD', 1, 1)}`]
		};
		for (const [name, make] of Object.entries(makers)) {
			const wrong: string[] = [];
			const N = 60;
			for (let i = 0; i < N; i++) {
				const [format, raw] = make();
				const value = raw.trim() || 'x';
				const modules = await modulesOf(format, value);
				const where = place(modules, 2, 8, ROTATIONS[i % 4], 0);
				const p = await print({ format, value, ...where });
				const [found, ...more] = await read(p);
				// The check digit is ours to add; everything before it has to be what was asked for.
				const got = ['ean13', 'ean8', 'upca', 'itf14'].includes(format) ? found?.text.slice(0, -1) : found?.text;
				if (got !== (format === 'upca' ? `0${value}` : value) || more.length || measure(p, { format, value, ...where })) wrong.push(`"${value}" read as ${found ? `"${found.text}"` : 'nothing'}`);
			}
			check(name.padEnd(14), !wrong.length, wrong.length ? `${wrong.length} of ${N}: ${wrong.slice(0, 5).join(', ')}` : `${N} of ${N}`);
		}
	}

	/** Call an exported function of scripts/barcodes/page.ts in the page. */
	const call = <K extends keyof typeof InPage>(fn: K, ...args: Parameters<(typeof InPage)[K]>) =>
		page.evaluate<Awaited<ReturnType<(typeof InPage)[K]>>>(`window.barcodes.${fn}(...${JSON.stringify(args)})`);

	console.log('\nThrough the Print button and the driver, which leaves some edges of a label blank');
	{
		const catalog = (file: string): LabelSpec[] => JSON.parse(fs.readFileSync(path.join(root, `src/lib/catalog/${file}.json`), 'utf8')).map(toLabelSpec);
		const pick = (labels: LabelSpec[], id: string) => labels.find((l) => l.id === id)!;
		const sp = catalog('sp');
		const t50: LabelSpec = { id: '5497', name: 'T53116', text: '', lengthMm: 70, widthMm: 40, paperDirection: 1, paperType: 1, gap: 3, padding: { top: 1, bottom: 1, left: 1, right: 1 } };
		// What each driver makes of a page, up to packing it. One SP label for each paper direction.
		const rigs: { name: string; family: 'sp' | 'g' | 't5080'; label: LabelSpec; sent(page: { width: number; height: number; data: Uint8Array }): Grid }[] = [
			...[pick(sp, '1842'), sp.find((l) => l.paperDirection === 1 && l.lengthMm >= 40 && l.widthMm >= 40)!].map((label) => ({
				name: `SP, paper direction ${label.paperDirection}`,
				family: 'sp' as const,
				label,
				sent: (page: { width: number; height: number; data: Uint8Array }) => composeSpCanvas(page, label)
			})),
			{ name: 'G', family: 'g', label: pick(catalog('g'), '118005'), sent: (page) => gRaster(gCanvas(page, pick(catalog('g'), '118005'), { dpmm: 8 }), pick(catalog('g'), '118005'), { dpmm: 8, headDots: 96 }) },
			{ name: 'T50, 70 mm wide', family: 't5080', label: t50, sent: (page) => t5080Raster(page, t50, 384) }
		];
		let seed = 7;
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		for (const { name, family, label, sent } of rigs) {
			const silent: string[] = [];
			const groundless: string[] = [];
			let lost = 0;
			const N = 48;
			for (let i = 0; i < N; i++) {
				const rotation = ROTATIONS[i % 4];
				const orientation = i % 8 < 4 ? 'landscape' : 'portrait';
				const [W, H] = (label.lengthMm >= label.widthMm) === (orientation === 'landscape') ? [label.lengthMm, label.widthMm] : [label.widthMm, label.lengthMm];
				const [w, h] = rotation % 180 ? [7, 12] : [12, 7];
				// Anywhere from half off one side to half off the other.
				const el = { format: 'ean8' as const, value: '96385074', showText: i % 3 > 0, rotation, w, h, x: random() * W - w / 2, y: random() * H - h / 2 };
				await call('design', family, label, orientation, el);
				const said = (await call('notes')).filter((n) => n.includes('printable part'));
				const { page: p, hasBarcode } = await call('pressPrint');
				if (hasBarcode !== true) silent.push('the driver isn’t told that there is a barcode');
				const g = sent({ width: p.width, height: p.height, data: Uint8Array.from(p.dots, Number) });
				const readable = (await read({ width: g.cols, height: g.rows, dots: g.data.join('') })).some((f) => f.text === el.value);
				if (!readable) lost++;
				const where = `${orientation} ${rotation}° at ${el.x.toFixed(1)}, ${el.y.toFixed(1)}`;
				if (!readable && !said.length) silent.push(where);
				if (readable && said.some((n) => n.includes('won’t scan'))) groundless.push(where);
			}
			check(name.padEnd(20), !silent.length && !groundless.length && lost > 0, silent.length || groundless.length ? `cut without a warning: ${silent.slice(0, 5).join('; ') || 'none'}; warned for nothing: ${groundless.slice(0, 5).join('; ') || 'none'}` : `${lost} of ${N} cut so that they can't be read, all with a warning`);
		}
		await call('design', 'sp', rigs[0].label, 'landscape', { format: 'ean13', value: '4006381333930' });
		const bad = await call('pressPrint');
		check('a page whose only barcode is refused', bad.hasBarcode === false && !bad.page.dots.includes('1'), 'blank, and not announced as a barcode');
	}

	console.log('\nIn the editor');
	{
		const label = (lengthMm: number, widthMm: number, id: string): LabelSpec => ({ id, name: id, text: '', lengthMm, widthMm, paperDirection: 1, paperType: 1, gap: 3, padding: { top: 1, bottom: 1, left: 1, right: 1 } });
		const start = () => call('design', 't5080', label(60, 40, 'a'), 'landscape', {});
		const got: string[] = [];
		const cases: [string | null, Format[], string][] = [
			// Typed content stays, even when it happens to be a sample; the untouched sample makes way for one that fits.
			['12345678', ['code39'], '12345678'],
			['12345678', ['ean13'], '12345678'],
			[null, ['ean13'], '4006381333931'],
			[null, ['code39', 'ean13', 'codabar'], '4006381333931']
		];
		for (const [typed, formats, wanted] of cases) {
			await start();
			const value = await call('switchFormat', typed, ...formats);
			if (value !== wanted) got.push(`${typed ?? 'the sample'} to ${formats.join(', ')} gives ${value}, not ${wanted}`);
		}
		check('content after choosing another format', !got.length, got.join('; ') || `${cases.length} of ${cases.length}`);

		const small = await call('shrink', label(80, 80, 'big'), label(40, 12, 'small'), { format: 'ean8', value: '96385074', x: 2, y: 20, w: 76, h: 1 });
		check('made too low by a smaller label', !small.ink && small.notes.some((n) => n.includes('at least 1 mm high')), `${small.h} mm: ${small.notes.join(' ')}`);
	}

	console.log('\nContent the format can’t hold, which must be explained and leave the label blank');
	{
		const wrong: string[] = [];
		for (const [format, value, why] of INVALID) {
			// White on black too: a black box with no code in it would also be something printed.
			const p = await print({ format, value, label: [120, 20], box: [1, 1, 118, 10], dpmm: 8, patch: { invert: value.length % 2 === 1 } });
			if (!p.error) wrong.push(`${format} "${value}" was accepted`);
			else if (!why.test(p.error)) wrong.push(`${format} "${value}": "${p.error}"`);
			if (p.dots.includes('1')) wrong.push(`${format} "${value}" printed something`);
		}
		check('refused, with the reason', !wrong.length, wrong.join('; ') || `${INVALID.length} of ${INVALID.length}`);
	}
	{
		const wrong: string[] = [];
		let n = 0;
		for (const [format, { codes }] of Object.entries(CODES) as [Format, (typeof CODES)[Format]][])
			for (const dpmm of DENSITIES)
				for (const rotation of ROTATIONS) {
					const { value } = codes[0];
					const where = place(await modulesOf(format, value), 1, dpmm, rotation, 0);
					// Half a dot less than the least it needs.
					where.box[rotation === 90 || rotation === 270 ? 3 : 2] -= 0.5 / dpmm;
					const p = await print({ format, value, ...where });
					n++;
					const [, least, side] = /at least ([\d.]+) mm (wide|high)/.exec(p.error ?? '') ?? [];
					if (!least || side !== (rotation % 180 ? 'high' : 'wide') || p.dots.includes('1')) wrong.push(`${format} at ${dpmm}/mm, ${rotation}°: ${p.error ?? 'accepted'}`);
					else {
						// The width it asks for has to be enough.
						where.box[rotation === 90 || rotation === 270 ? 3 : 2] = Number(least);
						const again = await print({ format, value, ...where });
						if (again.error || again.module !== 1) wrong.push(`${format} at ${dpmm}/mm: still refused at ${least} mm`);
					}
				}
		check('too narrow: blank, and the width it asks for works', !wrong.length, wrong.slice(0, 5).join('; ') || `${n} of ${n}`);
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
if (outDir) console.log(`\nPrints are in ${outDir}`);
console.log(`${failures ? `\n${failures} failed` : '\nall passed'} in ${((performance.now() - started) / 1000).toFixed(0)} s`);
process.exit(failures ? 1 : 0);
