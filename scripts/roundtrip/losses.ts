/**
 * Ways an export or import could lose part of a design, applied to an exported file of the named
 * case. scripts/test-roundtrip.ts has to notice every one of them.
 */
type Element = Record<string, unknown> & { type: string; x: number; y: number; w: number; h: number };
/** What an exported file with one template holds, as far as damaging it goes. */
export interface TemplateFile {
	label: Record<string, unknown>;
	orientation?: string;
	elements: Element[];
}

/**
 * Name of the case with two pictures that are easily taken for each other: its first two elements
 * are a narrow and a wide bar. Here because both the page (cases.ts) and the test need it.
 */
export const LOOKALIKES = 'two pictures alike at both ends';

/**
 * Name of the case whose text has no Latin letters. Fonts load by character range, so in a new browser
 * its Hebrew and Chinese, which the fonts lack, load nothing of the font that their lines are placed by.
 */
export const NO_LATIN = 'text without Latin letters';

/**
 * Name of the case with tilted and curved text that once went wrong. The test looks at its second
 * element (wrapped by the app) and its third (one Hebrew word) more closely.
 */
export const LIMITS = 'text, tilted and bent at the limits';

export interface Loss {
	/** Case whose file is damaged. */
	name: string;
	what: string;
	damage(file: TemplateFile): void;
}

/** Set `field` to `value` (or remove it) on the first element of `type` that has something else there. */
function lose(name: string, type: string, field: string, value?: unknown): Loss {
	return {
		name,
		what: `${type}: ${field} ${value === undefined ? 'lost' : `becomes ${JSON.stringify(value)}`}`,
		damage(file) {
			const el = file.elements.find((e) => e.type === type && e[field] !== undefined && e[field] !== value && e[field] !== false);
			if (!el) throw new Error(`No ${type} with another ${field} in "${name}"`);
			if (value === undefined) delete el[field];
			else el[field] = value;
		}
	};
}

type Cell = { text: string; align: string; colSpan?: number; rowSpan?: number };
const loseCell = (what: string, change: (cells: Cell[][]) => void): Loss => ({
	name: 'table, merged and uneven',
	what: `table: ${what}`,
	damage: (file) => change(file.elements[0].cells as Cell[][])
});

export const LOSSES: Loss[] = [
	lose('text, auto-fit', 'text', 'font', 'Inter'),
	lose('text, auto-fit', 'text', 'fit', false),
	lose('text, auto-fit', 'text', 'align', 'center'),
	lose('text, auto-fit', 'text', 'valign', 'middle'),
	lose('text, fixed size', 'text', 'size', 13.5),
	lose('text, fixed size', 'text', 'bold'),
	lose('text, fixed size', 'text', 'italic'),
	lose('text, fixed size', 'text', 'underline'),
	lose('text, fixed size', 'text', 'lineHeight', 1.15),
	lose('text with emoji', 'text', 'emojiGamma'),
	{ name: 'text with emoji', what: 'text: ditherEmoji lost', damage: (f) => void delete f.elements[1].ditherEmoji },
	{ name: 'text with emoji', what: 'text: emojiOutline lost', damage: (f) => void delete f.elements[2].emojiOutline },
	lose('text, tilted and bent', 'text', 'tilt'),
	lose('text, tilted and bent', 'text', 'path'),
	lose('text, tilted and bent', 'text', 'bend'),
	// Without line spacing, wrapping tilted text once never ended.
	lose(LIMITS, 'text', 'lineHeight', 0),
	lose('text around a round label', 'text', 'path'),
	lose('text around a round label', 'text', 'ringSide'),
	lose('text around a round label', 'text', 'ringAngle'),
	lose('text around a round label', 'text', 'ringSpan'),
	lose('icons', 'icon', 'strokeWidth', 2),
	lose('shapes', 'shape', 'fill'),
	lose('shapes', 'shape', 'radius', 0),
	lose('shapes', 'shape', 'thickness', 0.6),
	lose('shapes', 'shape', 'dashed'),
	lose('QR codes', 'qr', 'value', 'https://example.org'),
	lose('barcodes', 'barcode', 'format', 'code39'),
	lose('barcodes', 'barcode', 'value', 'SN-0042/b'),
	{ name: 'barcodes', what: 'barcode: text under the bars lost', damage: (f) => void (f.elements[0].showText = false) },
	{ name: 'barcodes', what: 'barcode: text under the bars comes back', damage: (f) => void (f.elements[4].showText = true) },
	lose('barcodes, turned and inverted', 'barcode', 'rotation', 0),
	lose('barcodes, turned and inverted', 'barcode', 'invert'),
	lose('images', 'image', 'dither'),
	lose('images', 'image', 'colorAsBlack'),
	lose('images', 'image', 'threshold', 128),
	// All of these are inside the black box, so they only show when the picture does.
	{ name: 'images, white on black', what: 'image: another picture', damage: (f) => void (f.elements[0].src = f.elements[2].src) },
	lose('images, white on black', 'image', 'dither', false),
	lose('images, white on black', 'image', 'colorAsBlack'),
	lose('images, white on black', 'image', 'threshold', 200),
	lose('images, white on black', 'image', 'rotation', 0),
	// A box looks the same turned, so for shapes it takes a line.
	lose('shapes', 'shape', 'rotation', 0),
	...['text', 'icon', 'qr', 'image', 'table'].map((type) => lose('every type turned 90°', type, 'rotation', 0)),
	...['text', 'icon', 'shape', 'qr', 'image', 'table'].map((type) => lose('every type white on black', type, 'invert')),
	loseCell('a cell loses its text', (c) => (c[2][1].text = '')),
	loseCell('a cell loses its alignment', (c) => (c[1][2].align = 'left')),
	loseCell('merged columns split', (c) => delete c[0][0].colSpan),
	loseCell('merged rows split', (c) => delete c[2][0].rowSpan),
	lose('table, merged and uneven', 'table', 'colWidths', [1, 1, 1]),
	lose('table, merged and uneven', 'table', 'rowHeights', [1, 1, 1, 1]),
	lose('table, merged and uneven', 'table', 'borderWidth', 0.3),
	lose('table, merged and uneven', 'table', 'padding', 0.6),
	lose('table, merged and uneven', 'table', 'font', 'Inter'),
	lose('table, merged and uneven', 'table', 'size', 9),
	lose('table, merged and uneven', 'table', 'bold'),
	lose('table, merged and uneven', 'table', 'valign', 'middle'),
	{ name: 'table, merged and uneven', what: 'table: border comes back', damage: (f) => void (f.elements[1].border = true) },
	{ name: 'overlapping layers', what: 'layers in reverse order', damage: (f) => void f.elements.reverse() },
	{ name: 'edited sideways, 50 × 80 as landscape', what: 'orientation lost', damage: (f) => void delete f.orientation },
	{ name: 'roll label cut to 73 mm', what: 'label back at its catalog length', damage: (f) => void (f.label.lengthMm = 120) },
	{ name: 'orientation switched after designing', what: 'positions before the switch lost', damage: (f) => f.elements.forEach((e) => delete e.turn) }
];
