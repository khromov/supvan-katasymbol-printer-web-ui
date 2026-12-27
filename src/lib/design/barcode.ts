/**
 * Bar codes: what each format accepts, encoding (by JsBarcode) and how a code is laid out on whole
 * printer dots. Content a format can't hold and boxes too small for the code come back as an error
 * with an explanation, and are then not drawn at all: a bar code that looks right but scans as
 * something else is worse than none.
 */
import JsBarcode from 'jsbarcode';

export type BarcodeFormat = 'code128' | 'ean13' | 'ean8' | 'upca' | 'code39' | 'itf' | 'itf14' | 'codabar';

interface FormatInfo {
	label: string;
	/** What the content may be, shown under the content field. */
	hint: string;
	/** Valid content, for a new bar code and as the placeholder. */
	sample: string;
	/** Name of the encoder in JsBarcode. */
	encoder: string;
	/** Clear space the format asks for left and right of the bars, in modules. */
	quiet: [number, number];
	/** Content is digits only, `digits` of them with the check digit if the format has a fixed length. */
	numeric?: { digits?: number };
}

export const BARCODE_FORMATS: Record<BarcodeFormat, FormatInfo> = {
	code128: { label: 'Code 128', hint: 'Letters, digits and symbols, without accents.', sample: '12345678', encoder: 'CODE128', quiet: [10, 10] },
	ean13: { label: 'EAN-13', hint: '12 digits plus a check digit, which is added if you leave it out.', sample: '4006381333931', encoder: 'EAN13', quiet: [11, 7], numeric: { digits: 13 } },
	ean8: { label: 'EAN-8', hint: '7 digits plus a check digit, which is added if you leave it out.', sample: '96385074', encoder: 'EAN8', quiet: [7, 7], numeric: { digits: 8 } },
	upca: { label: 'UPC-A', hint: '11 digits plus a check digit, which is added if you leave it out.', sample: '036000291452', encoder: 'UPC', quiet: [9, 9], numeric: { digits: 12 } },
	code39: { label: 'Code 39', hint: 'Capital letters, digits, spaces and - . $ / + %', sample: 'CODE-39', encoder: 'CODE39', quiet: [10, 10] },
	itf: { label: 'ITF (Interleaved 2 of 5)', hint: 'An even number of digits.', sample: '12345678', encoder: 'ITF', quiet: [10, 10], numeric: {} },
	itf14: { label: 'ITF-14', hint: '13 digits plus a check digit, which is added if you leave it out.', sample: '15400141288763', encoder: 'ITF14', quiet: [10, 10], numeric: { digits: 14 } },
	codabar: { label: 'Codabar', hint: 'Digits and - $ : / . + (start and stop letters A to D are optional).', sample: '40156', encoder: 'codabar', quiet: [10, 10] }
};

export const isBarcodeFormat = (v: unknown): v is BarcodeFormat => typeof v === 'string' && Object.hasOwn(BARCODE_FORMATS, v);

export interface EncodedBarcode {
	/** One character per module, '1' for a bar, starting and ending with a bar. */
	bars: string;
	/** The text printed under the bars. */
	text: string;
	/** How the encoded content differs from what was typed, if it does. */
	note?: string;
}

/** The modules and text of JsBarcode's encoder for `format`; throws when it refuses the content. */
function run(format: BarcodeFormat, value: string): { bars: string; text: string } {
	const out: { encodings?: { data: string; text: string }[] } = {};
	// `flat` leaves out the padding JsBarcode adds for its own drawing of EAN and UPC codes.
	JsBarcode(out, value, { format: BARCODE_FORMATS[format].encoder, flat: true });
	const parts = out.encodings ?? [];
	// Code 39 ends with the gap that follows every character.
	return { bars: parts.map((p) => p.data).join('').replace(/0+$/, ''), text: parts.map((p) => p.text).join('') };
}

/** The first few distinct characters of `value` that `allowed` doesn't match, quoted; empty if there are none. */
function strangers(value: string, allowed: RegExp): string {
	const list = [...value].filter((c) => !allowed.test(c)).map((c) => (/[\s\p{C}]/u.test(c) ? 'invisible characters' : `“${c}”`));
	return [...new Set(list)].slice(0, 5).join(', ');
}

/** Encode `value`, or say why it can't be. Surrounding spaces are ignored. */
export function encodeBarcode(format: BarcodeFormat, value: string): EncodedBarcode | { error: string } {
	const { label, numeric } = BARCODE_FORMATS[format];
	let content = value.trim();
	// Digits are often copied in groups, as they are printed: 4 006381 333931.
	if (numeric) content = content.replace(/[\s-]/g, '');
	if (!content) return { error: 'Type what the barcode should contain.' };
	try {
		if (numeric) {
			if (!/^[0-9]+$/.test(content)) return { error: `${label} can only hold digits, not ${strangers(content, /[0-9]/)}.` };
			const { digits } = numeric;
			if (!digits) {
				if (content.length % 2) return { error: `${label} needs an even number of digits; this has ${content.length}. Put a 0 in front if that suits your system.` };
				return run(format, content);
			}
			if (content.length !== digits && content.length !== digits - 1)
				return { error: `${label} needs ${digits - 1} digits, or ${digits} with the check digit; this has ${content.length}.` };
			const code = run(format, content.slice(0, digits - 1));
			if (content.length < digits) return { ...code, note: `Check digit ${code.text[digits - 1]} added.` };
			if (content !== code.text) return { error: `The check digit (the last one) is ${content[digits - 1]} but should be ${code.text[digits - 1]}. Check the number, or leave the last digit out to have it added.` };
			return code;
		}
		if (format === 'code39') {
			// Checked as typed: in capitals, ß would pass as SS and the ligature ﬁ as FI.
			const bad = strangers(content, /[0-9A-Za-z\-. $/+%]/);
			if (bad) return { error: `${label} can't hold ${bad}.` };
			const upper = content.toUpperCase();
			return { ...run(format, upper), note: upper === content ? undefined : `Code 39 only has capital letters, so this scans as ${upper}` };
		}
		if (format === 'codabar') {
			const [, start, body, stop] = /^([A-Da-d]?)(.*?)([A-Da-d]?)$/s.exec(content)!;
			const bad = strangers(body, /[0-9\-$:/.+]/);
			if (bad) return { error: `${label} can't hold ${bad}.` };
			if (!body) return { error: 'Type what the barcode should contain between the start and stop letters.' };
			if (!start !== !stop) return { error: `${label} needs both a start and a stop letter (A to D), or neither.` };
			return { ...run(format, content), note: start ? undefined : 'Start and stop letter A added.' };
		}
		// JsBarcode takes some accented letters for its own control codes, so they must not get there.
		const bad = strangers(content, /[\x20-\x7e]/);
		if (bad) return { error: `${label} can't hold ${bad}.` };
		return run(format, content);
	} catch {
		return { error: `This can't be encoded as ${label}.` };
	}
}

/** The part of a bar code element that decides how it is drawn. */
export interface BarcodeSpec {
	format: BarcodeFormat;
	value: string;
	/** Only for messages: turned a quarter, the length of the code is the height of its box. */
	rotation: number;
}

export interface BarcodeLayout extends EncodedBarcode {
	/** Width of one module in printer dots; a whole number, so all bars print at their exact width. */
	dots: number;
	/** Modules of clear space before the bars. */
	lead: number;
	/** Modules in all, clear space on both sides included. */
	modules: number;
}

/** One dot to spare, so that the code still lies inside its box after moving onto the dot grid. */
const SPARE_DOTS = 1;

/** Box size (mm, rounded up to what the inspector shows) a code needs for modules of `dots` dots. */
const sizeFor = (modules: number, dots: number, dpmm: number) => Math.ceil(((modules * dots + SPARE_DOTS) / dpmm) * 10 - 1e-6) / 10;
/** What the inspector calls that size. */
const wide = (spec: BarcodeSpec) => (spec.rotation === 90 || spec.rotation === 270 ? 'high' : 'wide');

/** Lowest box a code is drawn in, in mm: the lowest the editor lets one be drawn. Scaling a design can make it lower. */
const MIN_HEIGHT_MM = 1;

/** Fit a code into a box of `size` mm (`w` along the code) at `dpmm` dots per mm, or say why it doesn't. */
export function layoutBarcode(spec: BarcodeSpec, size: { w: number; h: number }, dpmm: number): BarcodeLayout | { error: string } {
	const code = encodeBarcode(spec.format, spec.value);
	if ('error' in code) return code;
	const [lead, trail] = BARCODE_FORMATS[spec.format].quiet;
	const modules = lead + code.bars.length + trail;
	const dots = Math.floor((size.w * dpmm - SPARE_DOTS) / modules + 1e-6);
	if (dots < 1) return { error: `No room for this content: the box has to be at least ${sizeFor(modules, 1, dpmm)} mm ${wide(spec)}, better ${sizeFor(modules, 2, dpmm)} mm.` };
	if (size.h < MIN_HEIGHT_MM - 1e-6) return { error: `No room for the bars: the box has to be at least ${MIN_HEIGHT_MM} mm ${wide(spec) === 'wide' ? 'high' : 'wide'}.` };
	return { ...code, dots, lead, modules };
}

/** Space in mm between the sides of a code's box and the edges of what is printed; negative where the box sticks out. */
export interface Room {
	/** Before the first bar and after the last. */
	start: number;
	end: number;
	top: number;
	bottom: number;
}

/** What the edge of the printed area takes off the bars: whole bars at an end, most of their height, or nothing that matters. */
function cutOff(showText: boolean, layout: BarcodeLayout, size: { w: number; h: number }, room: Room, dpmm: number): 'ends' | 'height' | null {
	const mod = layout.dots / dpmm;
	const before = (size.w - layout.modules * mod) / 2 + layout.lead * mod;
	const after = size.w - before - layout.bars.length * mod;
	// Half a dot of play for the move onto the dot grid.
	const play = 0.5 / dpmm;
	if (room.start + before < -play || room.end + after < -play) return 'ends';
	// The text takes up to about a third of the box, at the bottom.
	const high = showText ? size.h * 0.65 : size.h;
	const printed = Math.min(high, size.h + room.bottom) - Math.max(0, -room.top);
	return printed < high / 2 ? 'height' : null;
}

/** Things that will print but may not scan, for a code in a box of `size` mm with `room` around it. */
export function barcodeWarnings(spec: BarcodeSpec & { showText: boolean; invert?: boolean }, layout: BarcodeLayout, size: { w: number; h: number }, room: Room, dpmm: number): string[] {
	const out: string[] = [];
	const cut = cutOff(spec.showText, layout, size, room, dpmm);
	if (cut === 'ends') out.push('Some of the bars are outside the printable part of the label, so this won’t scan. Move the barcode or make it smaller.');
	if (cut === 'height') out.push('Most of the height of the bars is outside the printable part of the label, so this may not scan. Move the barcode.');
	if (layout.dots < 2)
		out.push(`The thinnest bars are one dot (${(1 / dpmm).toFixed(2)} mm), too fine for many scanners. Make the box at least ${sizeFor(layout.modules, 2, dpmm)} mm ${wide(spec)}.`);
	if (spec.format === 'itf' && layout.text.length < 6) out.push('Many scanners ignore ITF codes with fewer than 6 digits.');
	if (spec.invert) out.push('Many scanners can’t read white bars on black.');
	return out;
}

/** Text under the bars, placed in modules counted from the first bar. */
interface Caption {
	text: string;
	from: number;
	to: number;
	align: 'left' | 'center' | 'right';
}

/**
 * Where the text goes and which bars reach down into it: EAN and UPC codes have their digits in
 * groups between longer guard bars, the others one centred line.
 */
function captions(format: BarcodeFormat, { text, bars }: EncodedBarcode): { parts: Caption[]; tall: [number, number][] } {
	const n = bars.length;
	const part = (a: number, b: number, from: number, to: number, align: Caption['align'] = 'center'): Caption => ({ text: text.slice(a, b), from, to, align });
	const [before, after] = BARCODE_FORMATS[format].quiet;
	switch (format) {
		case 'ean13':
			return { parts: [part(0, 1, -before, 0, 'left'), part(1, 7, 3, 45), part(7, 13, 50, 92)], tall: [[0, 3], [45, 50], [92, 95]] };
		case 'ean8':
			return { parts: [part(0, 4, 3, 31), part(4, 8, 36, 64)], tall: [[0, 3], [31, 36], [64, 67]] };
		case 'upca':
			return {
				parts: [part(0, 1, -before, 0, 'left'), part(1, 6, 10, 45), part(6, 11, 50, 85), part(11, 12, n, n + after, 'right')],
				tall: [[0, 10], [45, 50], [85, 95]]
			};
		default:
			return { parts: [part(0, text.length, 0, n)], tall: [] };
	}
}

/** Font of the text under the bars. */
export const barcodeFont = (px: number) => `400 ${px}px "Roboto Mono", ui-monospace, monospace`;

/** Largest text size in mm, for codes whose text isn't tied to the bars. */
const MAX_TEXT_MM = 3.2;

/**
 * Draw a code in a box `w` x `h` canvas units. `dot` is the size of a printer dot in those units, and
 * `snap` moves a length along either axis onto the canvas's pixels.
 */
export function drawBarcode(
	ctx: CanvasRenderingContext2D,
	spec: BarcodeSpec & { showText: boolean },
	layout: BarcodeLayout,
	w: number,
	h: number,
	dot: number,
	dpmm: number,
	snap: { x: (v: number) => number; y: (v: number) => number },
	ink: string
) {
	const mod = layout.dots * dot;
	// Every edge is a whole number of dots from this one, so snapping it puts them all on the grid.
	const x0 = snap.x((w - layout.modules * mod) / 2) + layout.lead * mod;
	const top = snap.y(0);
	ctx.fillStyle = ink;

	let bottom = snap.y(h);
	let tallBottom = bottom;
	const { parts, tall } = captions(spec.format, layout);
	if (spec.showText) {
		ctx.textBaseline = 'alphabetic';
		ctx.textAlign = 'left';
		// A digit of an EAN or UPC code is 7 modules wide; the size leaves a little air between them.
		let px = tall.length ? 10.8 * mod : MAX_TEXT_MM * dpmm * dot;
		px = Math.min(px, h * 0.3);
		ctx.font = barcodeFont(100);
		if (!tall.length) px = Math.min(px, ((layout.bars.length * mod) / ctx.measureText(layout.text).width) * 100);
		ctx.font = barcodeFont(px);
		const m = ctx.measureText(/^[0-9]*$/.test(layout.text) ? '0' : '(gj');
		const gap = Math.max(dot, px * 0.12);
		// On the grid, for even letters, and at most a dot up: glyphs reach a little past their measured edge.
		const baseline = snap.y(h - m.actualBoundingBoxDescent - dot / 2);
		bottom = snap.y(baseline - m.actualBoundingBoxAscent - gap);
		tallBottom = snap.y(baseline - m.actualBoundingBoxAscent / 2);
		for (const p of parts) {
			const width = ctx.measureText(p.text).width;
			const from = x0 + p.from * mod;
			const room = (p.to - p.from) * mod - width;
			ctx.fillText(p.text, from + (p.align === 'left' ? 0 : p.align === 'right' ? room : room / 2), baseline);
		}
	}
	for (const { index, 0: bar } of layout.bars.matchAll(/1+/g)) {
		const isTall = tall.some(([a, b]) => index >= a && index < b);
		ctx.fillRect(x0 + index * mod, top, bar.length * mod, (isTall ? tallBottom : bottom) - top);
	}
}
