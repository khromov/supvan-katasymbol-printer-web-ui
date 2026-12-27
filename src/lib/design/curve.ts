/**
 * Text that doesn't run straight across its box: tilted, bent into an arc, or running around an
 * ellipse. This works out where every piece of the text goes; render.ts draws the pieces.
 *
 * Curved text is placed one grapheme at a time, each standing upright on the curve, spaced as in the
 * straight line (so kerning is kept). Letters are spaced along the edge of the line that faces the
 * inside of the curve, where they are closest together, so they never run into each other.
 */
import { DEFAULT_BEND, DEFAULT_RING_SPAN, PT_TO_MM, type TextElement } from './model';

type Point = [x: number, y: number];

/** How far ink reaches from the pen position, in the text's own directions. */
interface Ink {
	left: number;
	right: number;
	ascent: number;
	descent: number;
}

export interface Piece {
	text: string;
	/** Pen position, and the direction the baseline runs there (radians, clockwise). */
	x: number;
	y: number;
	angle: number;
	ink: Ink;
	/** Only draw what falls inside this outline. */
	clip?: Point[];
}

export interface ShapedText {
	/** Font size in canvas units. */
	px: number;
	pieces: Piece[];
	underlines: { points: Point[]; thickness: number }[];
}

export interface TextTools {
	setFont(ctx: CanvasRenderingContext2D, el: TextElement, px: number): void;
	wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): { lines: string[]; broke: boolean };
}

const RAD = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Scripts written right to left, some of them with joined letters. */
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The text runs in another way than straight across its box. */
export const isShaped = (el: TextElement) => !!el.path || (el.tilt ?? 0) % 360 !== 0;

/** Sizes of the font the lines are laid out with. */
interface Font {
	px: number;
	lineH: number;
	/** The line box: one font size high, around the middle of the font's own. Same for every text. */
	ascent: number;
	descent: number;
	cap: number;
	space: number;
}

function fontOf(ctx: CanvasRenderingContext2D, el: TextElement, px: number): Font {
	const m = ctx.measureText('H');
	const up = m.fontBoundingBoxAscent ?? px * 0.8;
	const down = m.fontBoundingBoxDescent ?? px * 0.2;
	const trim = (up + down - px) / 2;
	return { px, lineH: px * el.lineHeight, ascent: up - trim, descent: down - trim, cap: m.actualBoundingBoxAscent ?? px * 0.7, space: ctx.measureText(' ').width };
}

const underlineAt = (px: number) => ({ top: px * 0.12, thickness: Math.max(1, px * 0.07) });

/** Ink of `text`, at least as high as the line box, so that text doesn't shift with every letter typed. */
function inkOf(ctx: CanvasRenderingContext2D, text: string, f: Font): Ink {
	const m = ctx.measureText(text);
	return {
		left: m.actualBoundingBoxLeft ?? 0,
		right: m.actualBoundingBoxRight ?? m.width,
		ascent: Math.max(f.ascent, m.actualBoundingBoxAscent ?? 0),
		descent: Math.max(f.descent, m.actualBoundingBoxDescent ?? 0)
	};
}

/** Part of a line that is placed on the curve as one rigid piece. */
interface Cell {
	text: string;
	/** Middle of the part, along the line from the start of its ink. */
	at: number;
	/** Pen position relative to that middle. */
	pen: number;
	ink: Ink;
	/** The part of the line this cell shows, when `text` is the whole line. */
	slice?: [number, number];
}

interface Line {
	cells: Cell[];
	/** Width of the ink. */
	length: number;
	ascent: number;
	descent: number;
}

function measureLine(ctx: CanvasRenderingContext2D, text: string, f: Font): Line {
	const ink = inkOf(ctx, text, f);
	const length = Math.max(0, ink.left + ink.right);
	const line: Line = { cells: [], length, ascent: ink.ascent, descent: ink.descent };
	if (!text.trim() || !length) return { ...line, length: 0 };
	if (RTL.test(text)) {
		// Taking these apart would lose the order and the joined letter shapes that the canvas works
		// out for the line. Show the whole line through narrow slices instead, each turned a little:
		// so little that a stroke running through several of them doesn't break into steps.
		const n = Math.max(1, Math.ceil(length / Math.max(1, f.px * 0.02)));
		for (let i = 0; i < n; i++) {
			const slice: [number, number] = [(length * i) / n, (length * (i + 1)) / n];
			const at = (slice[0] + slice[1]) / 2;
			line.cells.push({ text, at, pen: ink.left - at, ink: { ...ink, left: ink.left - slice[0], right: slice[1] - ink.left }, slice });
		}
		return line;
	}
	let prefix = '';
	let before = 0;
	for (const { segment } of graphemes.segment(text)) {
		prefix += segment;
		const after = ctx.measureText(prefix).width;
		if (segment.trim()) {
			const own = inkOf(ctx, segment, f);
			// The letter stands on the curve with the middle of its ink, or a short text would lean.
			const middle = (own.right - own.left) / 2;
			const pen = ink.left + (before + after - ctx.measureText(segment).width) / 2;
			line.cells.push({ text: segment, at: pen + middle, pen: -middle, ink: own });
		}
		before = after;
	}
	return line;
}

/** A curve's baseline at distance `s` along it, and the direction it runs there. */
type Track = (s: number) => { x: number; y: number; angle: number };

/** The point `down` below the baseline at distance `s`. */
function below(track: Track, s: number, down: number): Point {
	const p = track(s);
	return [p.x - Math.sin(p.angle) * down, p.y + Math.cos(p.angle) * down];
}

/** Place a line on a curve, its ink starting at distance `start`. */
function placeLine(out: ShapedText, line: Line, track: Track, start: number, underline?: boolean) {
	for (const c of line.cells) {
		const p = track(start + c.at);
		const piece: Piece = { text: c.text, x: p.x + Math.cos(p.angle) * c.pen, y: p.y + Math.sin(p.angle) * c.pen, angle: p.angle, ink: c.ink };
		if (c.slice) {
			// Half a pixel wider than the slice, so no seam shows between two of them.
			const from = start + c.slice[0] - 0.5;
			const to = start + c.slice[1] + 0.5;
			piece.clip = [below(track, from, -c.ink.ascent), below(track, to, -c.ink.ascent), below(track, to, c.ink.descent), below(track, from, c.ink.descent)];
		}
		out.pieces.push(piece);
	}
	if (!underline || !line.length) return;
	const { top, thickness } = underlineAt(out.px);
	const steps = clamp(Math.ceil(line.length / 3), 1, 400);
	const points = Array.from({ length: steps + 1 }, (_, i) => below(track, start + (line.length * i) / steps, top + thickness / 2));
	out.underlines.push({ points, thickness });
}

/** The space the pieces take up. */
function bounds({ pieces, underlines }: ShapedText) {
	const b = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
	const add = (x: number, y: number) => {
		b.left = Math.min(b.left, x);
		b.right = Math.max(b.right, x);
		b.top = Math.min(b.top, y);
		b.bottom = Math.max(b.bottom, y);
	};
	for (const { x, y, angle, ink } of pieces) {
		const c = Math.cos(angle);
		const s = Math.sin(angle);
		for (const across of [-ink.left, ink.right]) for (const down of [-ink.ascent, ink.descent]) add(x + across * c - down * s, y + across * s + down * c);
	}
	for (const { points, thickness } of underlines) {
		for (const [x, y] of points) {
			add(x - thickness / 2, y - thickness / 2);
			add(x + thickness / 2, y + thickness / 2);
		}
	}
	return b;
}

function move(t: ShapedText, dx: number, dy: number) {
	const shift = (p: Point) => {
		p[0] += dx;
		p[1] += dy;
	};
	for (const p of t.pieces) {
		p.x += dx;
		p.y += dy;
		p.clip?.forEach(shift);
	}
	for (const u of t.underlines) u.points.forEach(shift);
}

/** Put the text in its box by its outer bounds, where `align` and `valign` say. True when it fits. */
function settle(t: ShapedText, el: TextElement, w: number, h: number): boolean {
	if (!t.pieces.length) return true;
	const b = bounds(t);
	const spareX = w - (b.right - b.left);
	const spareY = h - (b.bottom - b.top);
	move(t, spareX * share(el.align) - b.left, spareY * share(el.valign) - b.top);
	return spareX >= 0 && spareY >= 0;
}

/** The share of the free space that goes before the text. */
const share = (a: TextElement['align'] | TextElement['valign']) => (a === 'left' || a === 'top' ? 0 : a === 'right' || a === 'bottom' ? 1 : 0.5);

type Laid = { text: ShapedText; fits: boolean };

/** Up to this many spaces, fitted text is tried with every combination of line breaks (1024 of them). */
const MAX_GAPS = 10;

/** Straight lines turned by `tilt` inside the box. */
function layTilted(ctx: CanvasRenderingContext2D, el: TextElement, w: number, h: number, f: Font, tools: TextTools): Laid {
	const angle = ((el.tilt ?? 0) % 360) * RAD;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const inks = new Map<string, Ink>();
	const inkOfLine = (l: string): Ink => {
		const ink = inks.get(l) ?? inkOf(ctx, l, f);
		inks.set(l, ink);
		return ink;
	};
	const place = (lines: string[]): Laid => {
		const text: ShapedText = { px: f.px, pieces: [], underlines: [] };
		const measured = lines.map((l) => ({ l, ink: inkOfLine(l) }));
		const widest = Math.max(...measured.map(({ ink }) => ink.left + ink.right));
		measured.forEach(({ l, ink }, i) => {
			if (!l.trim()) return;
			const along = (widest - ink.left - ink.right) * share(el.align);
			const track: Track = (s) => ({ x: s * cos - i * f.lineH * sin, y: s * sin + i * f.lineH * cos, angle });
			const length = ink.left + ink.right;
			placeLine(text, { cells: [{ text: l, at: length / 2, pen: ink.left - length / 2, ink }], length, ascent: ink.ascent, descent: ink.descent }, track, along, el.underline);
		});
		return { text, fits: settle(text, el, w, h) };
	};
	// As typed, if that fits; otherwise wrapped. The more lines, the shorter each may be, as the
	// corners of the block have to stay inside the box.
	const typed = el.text.split('\n');
	const plain = place(typed);
	if (plain.fits) return plain;
	const gaps = [...el.text.matchAll(/[^\S\n]+/g)];
	if (el.fit && gaps.length <= MAX_GAPS) {
		// A slanted block has more room in the middle than at its corners, so the best breaks aren't
		// the ones that fill each line. Try them all.
		for (let set = 1; set < 1 << gaps.length; set++) {
			let broken = '';
			let from = 0;
			gaps.forEach((g, i) => {
				if (!((set >> i) & 1)) return;
				broken += `${el.text.slice(from, g.index)}\n`;
				from = g.index + g[0].length;
			});
			const wrapped = place((broken + el.text.slice(from)).split('\n'));
			if (wrapped.fits) return wrapped;
		}
		return plain;
	}
	const [c, s] = [Math.abs(cos), Math.abs(sin)];
	// There are never more lines than words; without that limit, no line spacing would mean no end.
	for (let n = typed.length; n <= typed.length + gaps.length; n++) {
		const blockH = (n - 1) * f.lineH + f.px;
		const room = Math.min(c > 1e-6 ? (w - blockH * s) / c : Infinity, s > 1e-6 ? (h - blockH * c) / s : Infinity);
		if (room < f.px * 0.4 || blockH * c > h || blockH * s > w) break;
		const { lines, broke } = tools.wrap(ctx, el.text, room);
		if (broke) break;
		const wrapped = place(lines);
		if (wrapped.fits) return wrapped;
	}
	if (el.fit) return plain;
	// Too large for the box: wrap at the longest line the box has room for at this angle.
	return { ...place(tools.wrap(ctx, el.text, Math.min(c > 1e-6 ? w / c : Infinity, s > 1e-6 ? h / s : Infinity)).lines), fits: false };
}

/** Lines on arcs around one centre, the longest one bent through exactly `bend` degrees. */
function layArc(ctx: CanvasRenderingContext2D, el: TextElement, w: number, h: number, f: Font): Laid {
	const text: ShapedText = { px: f.px, pieces: [], underlines: [] };
	const lines = el.text.split('\n').map((l) => measureLine(ctx, l, f));
	const bend = clamp(el.bend ?? DEFAULT_BEND, -180, 180);
	const up = bend >= 0;
	// Never quite straight: the radius would be infinite.
	const sweep = Math.max(0.1, Math.abs(bend)) * RAD;
	const tilt = ((el.tilt ?? 0) % 360) * RAD;
	// Radius of the first baseline. Letters are spaced on the inside: the baseline of text bent up,
	// the top of the capitals of text bent down.
	const first = Math.max(...lines.map((l, i) => l.length / sweep + (up ? i * f.lineH : f.cap - i * f.lineH)));
	lines.forEach((line, i) => {
		if (!line.length) return;
		const radius = up ? first - i * f.lineH : first + i * f.lineH;
		const spaced = up ? radius : radius - f.cap;
		const track: Track = (s) => {
			const a = up ? s / spaced : -s / spaced;
			// From the centre straight up to the baseline (text bent up) or straight down, turned by `a`.
			const r = up ? -radius : radius;
			return { x: -r * Math.sin(a + tilt), y: r * Math.cos(a + tilt), angle: a + tilt };
		};
		const room = sweep * spaced;
		placeLine(text, line, track, -room / 2 + (room - line.length) * share(el.align), el.underline);
	});
	return { text, fits: settle(text, el, w, h) };
}

/** Distances along an ellipse with half axes `a` and `b`, from its top, clockwise. */
function ellipse(a: number, b: number) {
	const STEPS = 720;
	const step = (Math.PI * 2) / STEPS;
	const to = new Float64Array(STEPS + 1);
	for (let i = 1; i <= STEPS; i++) {
		const t = (i - 0.5) * step;
		to[i] = to[i - 1] + Math.hypot(a * Math.cos(t), b * Math.sin(t)) * step;
	}
	const length = to[STEPS];
	return {
		length,
		/** The angle parameter of the point at distance `s`; any `s`, also negative or past a full round. */
		at(s: number): number {
			s = ((s % length) + length) % length;
			let lo = 0;
			let hi = STEPS;
			while (hi - lo > 1) {
				const mid = (lo + hi) >> 1;
				if (to[mid] <= s) lo = mid;
				else hi = mid;
			}
			return (lo + (s - to[lo]) / (to[hi] - to[lo] || 1)) * step;
		}
	};
}

/** How far fitted text may reach in from the edge of the ellipse, as a share of its smaller half axis. */
const RING_DEPTH = 0.6;

/** Lines around the ellipse that fills the box, the outermost one along its edge. */
function layRing(ctx: CanvasRenderingContext2D, el: TextElement, w: number, h: number, f: Font): Laid {
	const lines = el.text.split('\n').map((l) => measureLine(ctx, l, f));
	const top = el.ringSide !== 'bottom';
	const last = lines.length - 1;
	const span = clamp(el.ringSpan ?? DEFAULT_RING_SPAN, 1, 360);
	const underlined = el.underline ? underlineAt(f.px).top + underlineAt(f.px).thickness : 0;
	const place = (inset: number): Laid => {
		const text: ShapedText = { px: f.px, pieces: [], underlines: [] };
		let fits = true;
		lines.forEach((line, i) => {
			if (!line.length) return;
			// Depth of the baseline. The first line is the outermost along the top, the last along the bottom.
			const depth = inset + (top ? lines[0].ascent + i * f.lineH : Math.max(lines[last].descent, underlined) + (last - i) * f.lineH);
			// Letters are spaced along their inside edge: at the bottom, the top of the capitals.
			const lift = top ? 0 : f.cap;
			const a = Math.max(f.px * 0.1, w / 2 - depth - lift);
			const b = Math.max(f.px * 0.1, h / 2 - depth - lift);
			const e = ellipse(a, b);
			const track: Track = (s) => {
				const t = top ? e.at(s) : Math.PI - e.at(s);
				const [sin, cos] = [Math.sin(t), Math.cos(t)];
				const angle = top ? Math.atan2(b * sin, a * cos) : Math.atan2(-b * sin, -a * cos);
				// "Down" from the top of the capitals to the baseline is outward at the bottom.
				return { x: w / 2 + a * sin - Math.sin(angle) * lift, y: h / 2 - b * cos + Math.cos(angle) * lift, angle };
			};
			const anchor = (((el.ringAngle ?? 0) % 360) / 360) * e.length;
			placeLine(text, line, track, anchor - line.length * share(el.align), el.underline);
			const inner = depth + (top ? line.descent : line.ascent);
			// A full round leaves a space between the text's end and its start.
			if (line.length > (span / 360) * e.length || line.length + f.space > e.length || inner > (Math.min(w, h) / 2) * RING_DEPTH) fits = false;
		});
		return { text, fits };
	};
	// Letters are straight, so their corners stick out past the ellipse a little: move in by as much.
	let inset = 0;
	let laid = place(inset);
	for (let i = 0; laid.text.pieces.length; i++) {
		const b = bounds(laid.text);
		const over = Math.max(-b.left, -b.top, b.right - w, b.bottom - h);
		if (over <= 0.01) break;
		if (i === 4) return { ...laid, fits: false };
		inset += over;
		laid = place(inset);
	}
	return laid;
}

/**
 * Lay out tilted or curved text in a box of `w` x `h` canvas units, `scale` units to the mm. With
 * `fit`, at the largest size that keeps the text inside the box.
 */
export function shapeText(ctx: CanvasRenderingContext2D, el: TextElement, w: number, h: number, scale: number, tools: TextTools): ShapedText {
	if (!el.text.trim()) return { px: 1, pieces: [], underlines: [] };
	// A unit clear of the box's edges, as anti-aliased ink reaches a little further than measured.
	const edge = 1;
	w = Math.max(1, w - edge * 2);
	h = Math.max(1, h - edge * 2);
	const lay = (px: number): Laid => {
		tools.setFont(ctx, el, px);
		const f = fontOf(ctx, el, px);
		return el.path === 'ellipse' ? layRing(ctx, el, w, h, f) : el.path === 'arc' ? layArc(ctx, el, w, h, f) : layTilted(ctx, el, w, h, f, tools);
	};
	const done = ({ text }: Laid) => (move(text, edge, edge), text);
	if (!el.fit) return done(lay(el.size * PT_TO_MM * scale));
	let lo = 1;
	let hi = Math.max(2, Math.max(w, h) * 1.5);
	let best = lay(lo);
	for (let i = 0; i < 18; i++) {
		const mid = (lo + hi) / 2;
		const laid = lay(mid);
		if (laid.fits) {
			best = laid;
			lo = mid;
		} else hi = mid;
	}
	return done(best);
}

/** Whether a point is on the text, give or take `slack`; all in canvas units, in the text's box. */
export function hitsText(t: ShapedText, x: number, y: number, slack: number): boolean {
	return t.pieces.some((p) => {
		const [c, s] = [Math.cos(p.angle), Math.sin(p.angle)];
		const along = (x - p.x) * c + (y - p.y) * s;
		const down = -(x - p.x) * s + (y - p.y) * c;
		return along >= -p.ink.left - slack && along <= p.ink.right + slack && down >= -p.ink.ascent - slack && down <= p.ink.descent + slack;
	});
}
