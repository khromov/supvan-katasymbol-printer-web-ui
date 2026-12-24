import { newId, type DesignElement, type ElementGeometry } from '../design/model';
import type { Family, LabelSpec } from '../printer/types';
import { printer } from './printer.svelte';

const STORAGE_KEY = 'katasymbol-web:v1';

export type Orientation = 'portrait' | 'landscape';

/** A complete label design: what templates save and load. */
export interface LabelDesign {
	label: LabelSpec;
	/**
	 * The printer family the label belongs to: a label only exists in its own family's catalog.
	 * Absent in templates saved before it was recorded.
	 */
	family?: Family;
	orientation: Orientation;
	elements: DesignElement[];
}

/** How a label comes in its own frame (lengthMm x widthMm); square counts as landscape. */
export const nativeOrientation = (label: LabelSpec): Orientation => (label.lengthMm >= label.widthMm ? 'landscape' : 'portrait');

/** The orientation in which `label` is edited turned, or not turned. */
const orientationWhen = (label: LabelSpec, turned: boolean): Orientation => {
	const native = nativeOrientation(label);
	return turned ? (native === 'landscape' ? 'portrait' : 'landscape') : native;
};

/**
 * The label turned a quarter turn, as the editor shows it in the other orientation. The editor's
 * top-left is the label's top-right: the printed bitmap is the view turned 90 degrees clockwise.
 * Paper direction flips too, so the design axis across the print head stays right.
 */
export function turnedLabel(label: LabelSpec): LabelSpec {
	const p = label.padding;
	return {
		...label,
		lengthMm: label.widthMm,
		widthMm: label.lengthMm,
		paperDirection: label.paperDirection === 0 ? 1 : 0,
		padding: { left: p.top, top: p.right, right: p.bottom, bottom: p.left }
	};
}

interface Saved {
	label: LabelSpec;
	labelAuto: boolean;
	elements: DesignElement[];
	density: number;
	copies: number;
	offsetX?: number;
	offsetY?: number;
	/** Orientation chosen per label id; labels without an entry are edited as they come. */
	orientations?: Record<string, Orientation>;
}

/** T53116, a common 40 x 30 mm T50 label, until the printer reports what is loaded. */
function defaultLabel(): LabelSpec {
	return {
		id: '5497',
		name: 'T53116',
		text: '40mm*30mm T53116E',
		lengthMm: 40,
		widthMm: 30,
		paperDirection: 1,
		paperType: 1,
		gap: 3,
		padding: { top: 1, bottom: 1, left: 1, right: 1 },
		extra: { ShapeType: 1 }
	};
}

function load(): Partial<Saved> {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		return raw ? JSON.parse(raw) : {};
	} catch {
		return {};
	}
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

class EditorStore {
	label = $state<LabelSpec>(defaultLabel());
	/** Follow the label detected in the printer. */
	labelAuto = $state(true);
	elements = $state<DesignElement[]>([]);
	selectedId = $state<string | null>(null);
	density = $state(4);
	copies = $state(1);
	cutType = $state(0);
	/** Print position offsets in the official dialog's units (4 dots per step, -48..48). */
	offsetX = $state(0);
	offsetY = $state(0);
	/** Bumped when the text field for a new element should grab focus. */
	focusRequest = $state(0);
	/** When set, the next icon picked replaces this icon element instead of adding one. */
	iconReplaceTarget = $state<string | null>(null);
	/** Orientation chosen per label id (see `orientation`). */
	orientations = $state<Record<string, Orientation>>({});
	/** Cell being edited in the selected table, as grid row/column. */
	tableCell = $state<{ id: string; r: number; c: number } | null>(null);
	/** Bumped when the selected table cell's text field should grab focus. */
	cellFocusRequest = $state(0);

	/** Layer copied with Ctrl/Cmd+C, kept in memory for pasting. */
	private clipboard: DesignElement | null = null;

	private past: string[] = [];
	private future: string[] = [];
	canUndo = $state(false);
	canRedo = $state(false);
	private saveTimer: ReturnType<typeof setTimeout> | null = null;

	constructor() {
		const s = load();
		if (s.label) this.label = s.label;
		if (typeof s.labelAuto === 'boolean') this.labelAuto = s.labelAuto;
		if (Array.isArray(s.elements)) this.elements = s.elements;
		if (s.density) this.density = s.density;
		if (s.copies) this.copies = s.copies;
		if (typeof s.offsetX === 'number') this.offsetX = s.offsetX;
		if (typeof s.offsetY === 'number') this.offsetY = s.offsetY;
		if (s.orientations && typeof s.orientations === 'object') this.orientations = s.orientations;
	}

	get selected(): DesignElement | undefined {
		return this.elements.find((e) => e.id === this.selectedId);
	}

	/** Orientation the label is edited in. */
	get orientation(): Orientation {
		return this.orientations[this.label.id] ?? nativeOrientation(this.label);
	}

	/** The editor shows the label turned a quarter turn; the bitmap is turned back for printing. */
	get turned(): boolean {
		return this.isTurned(this.label);
	}

	/** The label in editor coordinates: what all element geometry is relative to. */
	get view(): LabelSpec {
		return this.viewOf(this.label);
	}

	private isTurned(label: LabelSpec, orientations = this.orientations) {
		const o = orientations[label.id];
		return !!o && o !== nativeOrientation(label);
	}

	private viewOf(label: LabelSpec, orientations = this.orientations): LabelSpec {
		return this.isTurned(label, orientations) ? turnedLabel(label) : label;
	}

	/** The current design, detached from the store. */
	get design(): LabelDesign {
		return {
			label: $state.snapshot(this.label) as LabelSpec,
			family: printer.family,
			orientation: this.orientation,
			elements: $state.snapshot(this.elements) as DesignElement[]
		};
	}

	/**
	 * Replace the design with a saved one (undoable). A template for another label pins that label,
	 * so it opens as saved instead of being refitted to the label in the printer.
	 */
	loadDesign(d: LabelDesign) {
		this.checkpoint();
		// Design for the family the label is from. Under another family the label isn't in the
		// catalog, and the label picker would swap it for one that is (rescaling the design) the
		// next time the page loads.
		if (d.family) printer.setPreferredFamily(d.family);
		if (d.label.id !== this.label.id) this.labelAuto = false;
		this.label = clone(d.label);
		this.orientations = { ...this.orientations, [d.label.id]: d.orientation };
		this.elements = clone(d.elements);
		this.selectedId = null;
		this.tableCell = null;
		this.persist();
	}

	/**
	 * Edit the label in portrait or landscape. The first time, the design is scaled to fit the
	 * turned label and centered, like switching labels; switching back restores it (see
	 * `turnElements`). The choice is remembered for this label.
	 */
	setOrientation(o: Orientation) {
		if (o === this.orientation) return;
		this.checkpoint();
		const old = this.view;
		this.orientations = { ...this.orientations, [this.label.id]: o };
		this.turnElements(old, this.view);
		this.persist();
	}

	persist() {
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			const data: Saved = {
				label: $state.snapshot(this.label) as LabelSpec,
				labelAuto: this.labelAuto,
				elements: $state.snapshot(this.elements) as DesignElement[],
				density: this.density,
				copies: this.copies,
				offsetX: this.offsetX,
				offsetY: this.offsetY,
				orientations: $state.snapshot(this.orientations)
			};
			try {
				localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
			} catch {
				// Storage unavailable (private mode, quota); the design just won't persist.
			}
		}, 300);
	}

	private snapshot() {
		return JSON.stringify({
			elements: $state.snapshot(this.elements),
			label: $state.snapshot(this.label),
			orientations: $state.snapshot(this.orientations),
			labelAuto: this.labelAuto,
			family: printer.preferredFamily
		});
	}

	/** Record the current state before a change, for undo. */
	checkpoint() {
		this.past.push(this.snapshot());
		if (this.past.length > 100) this.past.shift();
		this.future = [];
		this.canUndo = true;
		this.canRedo = false;
	}

	private restore(raw: string) {
		const s = JSON.parse(raw);
		// Following the printer's label, and the printer family, go with the label: a step that
		// changes the label (opening a template, picking another one) also brings those back.
		if (s.label.id !== this.label.id) {
			if (typeof s.labelAuto === 'boolean') this.labelAuto = s.labelAuto;
			if (s.family) printer.setPreferredFamily(s.family);
		}
		this.elements = s.elements;
		this.label = s.label;
		if (s.orientations) this.orientations = s.orientations;
		if (this.selectedId && !this.elements.some((e) => e.id === this.selectedId)) this.selectedId = null;
		this.persist();
	}

	undo() {
		const prev = this.past.pop();
		if (!prev) return;
		this.future.push(this.snapshot());
		this.restore(prev);
		this.canUndo = this.past.length > 0;
		this.canRedo = true;
	}

	redo() {
		const next = this.future.pop();
		if (!next) return;
		this.past.push(this.snapshot());
		this.restore(next);
		this.canRedo = this.future.length > 0;
		this.canUndo = true;
	}

	add(el: DesignElement, focus = false) {
		this.checkpoint();
		this.elements.push(el);
		this.selectedId = el.id;
		if (focus) this.focusRequest++;
		this.persist();
	}

	update(id: string, patch: Partial<DesignElement>, record = true) {
		const el = this.elements.find((e) => e.id === id);
		if (!el) return;
		if (record) this.checkpoint();
		Object.assign(el, patch);
		this.persist();
	}

	remove(id = this.selectedId) {
		if (!id) return;
		this.checkpoint();
		this.elements = this.elements.filter((e) => e.id !== id);
		if (this.selectedId === id) this.selectedId = null;
		this.persist();
	}

	/** A copy of `el` with a fresh id, nudged down-right but kept on the label. */
	private offsetCopy(el: DesignElement): DesignElement {
		const copy = { ...clone(el), id: newId() };
		copy.x = Math.min(copy.x + 2, this.view.lengthMm - copy.w);
		copy.y = Math.min(copy.y + 2, this.view.widthMm - copy.h);
		return copy;
	}

	duplicate(id = this.selectedId) {
		const el = this.elements.find((e) => e.id === id);
		if (!el) return;
		this.add(this.offsetCopy($state.snapshot(el) as DesignElement));
	}

	copy(id = this.selectedId) {
		const el = this.elements.find((e) => e.id === id);
		if (el) this.clipboard = $state.snapshot(el) as DesignElement;
	}

	/** Paste the copied layer. Each paste steps further from the last, so repeats don't stack. */
	paste() {
		if (!this.clipboard) return;
		const copy = this.offsetCopy(this.clipboard);
		this.clipboard = clone(copy);
		this.add(copy);
	}

	reorder(id: string, dir: 'up' | 'down' | 'top' | 'bottom') {
		const i = this.elements.findIndex((e) => e.id === id);
		if (i < 0) return;
		this.checkpoint();
		const [el] = this.elements.splice(i, 1);
		const j = dir === 'top' ? this.elements.length : dir === 'bottom' ? 0 : dir === 'up' ? Math.min(this.elements.length, i + 1) : Math.max(0, i - 1);
		this.elements.splice(j, 0, el);
		this.persist();
	}

	clear() {
		if (!this.elements.length) return;
		this.checkpoint();
		this.elements = [];
		this.selectedId = null;
		this.persist();
	}

	/**
	 * Resize the label without scaling the design (a roll label cut to another length): the
	 * elements keep their size and stay centered.
	 */
	resizeLabel(label: LabelSpec) {
		if (this.label.lengthMm === label.lengthMm && this.label.widthMm === label.widthMm) return;
		const old = this.view;
		const turned = this.turned;
		const next = turned ? turnedLabel(label) : label;
		this.checkpoint();
		this.keepTurned(label, turned);
		const dx = (next.lengthMm - old.lengthMm) / 2;
		const dy = (next.widthMm - old.widthMm) / 2;
		for (const el of this.elements) {
			el.x += dx;
			el.y += dy;
		}
		this.label = label;
		this.persist();
	}

	/** Switch label, scaling the layout uniformly so it keeps its composition. */
	setLabel(label: LabelSpec, auto = this.labelAuto) {
		const old = this.label;
		if (old.id === label.id && old.lengthMm === label.lengthMm && old.widthMm === label.widthMm) {
			this.labelAuto = auto;
			this.label = label;
			this.persist();
			return;
		}
		// Before labelAuto changes, so undo brings it back along with the label.
		this.checkpoint();
		this.labelAuto = auto;
		const from = this.viewOf(old);
		if (label.id === old.id) {
			// The same label at another size, e.g. a roll back at its catalog length.
			this.keepTurned(label, this.turned);
		} else if (this.elements.length || this.orientations[old.id]) {
			// Another label: keep editing the design the way it is laid out, instead of showing the
			// new label however it was last shown, which would rescale the design to a differently
			// shaped frame. An empty label that was never turned has nothing to keep and opens as
			// it comes.
			this.orientations = { ...this.orientations, [label.id]: this.carriedOrientation(old, label) };
		}
		this.fitElements(from, this.viewOf(label));
		this.label = label;
		this.persist();
	}

	/**
	 * Keep `label`, the current label at a new size, turned or not as it is now. The stored
	 * orientation says portrait or landscape, and which of the two is the label's own flips when
	 * its length crosses its width; without this a shortened roll would suddenly count as turned
	 * and print sideways.
	 */
	private keepTurned(label: LabelSpec, turned: boolean) {
		if (turned || this.orientations[label.id]) this.orientations = { ...this.orientations, [label.id]: orientationWhen(label, turned) };
	}

	/** The orientation for `next` that continues the one `old` (the current label) is edited in. */
	private carriedOrientation(old: LabelSpec, next: LabelSpec): Orientation {
		const square = (l: LabelSpec) => l.lengthMm === l.widthMm;
		// Same shape on screen: portrait stays portrait.
		if (!square(old) && !square(next)) return this.orientation;
		// A square label looks the same both ways, so keep whether the design is printed turned.
		return orientationWhen(next, this.turned);
	}

	/** Scale the layout uniformly from one editor frame to another, keeping its composition. */
	private fitElements(old: LabelSpec, next: LabelSpec) {
		const s = Math.min(next.lengthMm / old.lengthMm, next.widthMm / old.widthMm);
		const dx = (next.lengthMm - old.lengthMm * s) / 2;
		const dy = (next.widthMm - old.widthMm * s) / 2;
		if (!Number.isFinite(s) || s <= 0 || (Math.abs(s - 1) <= 1e-6 && !dx && !dy)) return;
		for (const el of this.elements) scaleElement(el, s, dx, dy);
	}

	/**
	 * Lay the design out in the label's other orientation. Scaling it to fit on every switch would
	 * shrink it each time (both directions scale down), so each element records where it was:
	 * one that hasn't been moved or resized since the last switch goes back there exactly, and
	 * switching back and forth loses nothing. The rest (a first switch, new and changed elements)
	 * are scaled by the same factor as the restored ones, so the design stays in proportion, or
	 * to fit the turned label when nothing is restored.
	 */
	private turnElements(old: LabelSpec, next: LabelSpec) {
		const from: [number, number] = [old.lengthMm, old.widthMm];
		const to: [number, number] = [next.lengthMm, next.widthMm];
		const before = this.elements.map(geometryOf);
		const restore = this.elements.map((el, i) => {
			const t = el.turn;
			const usable =
				t && Array.isArray(t.view) && t.view[0] === from[0] && t.view[1] === from[1] && isGeometryLike(t.at, before[i]) && isGeometryLike(t.back, before[i]);
			return usable && sameGeometry(t.at, before[i]) ? t.back : null;
		});
		// The restored elements' own scale; the middle one, in case some were shrunk to stay on the label.
		const ratios = restore.flatMap((g, i) => (g && before[i].w > 0 && g.w > 0 ? [g.w / before[i].w] : [])).sort((a, b) => a - b);
		let s = ratios.length ? ratios[ratios.length >> 1] : Math.min(to[0] / from[0], to[1] / from[1]);
		if (!Number.isFinite(s) || s <= 0) s = 1;
		this.elements.forEach((el, i) => {
			const back = restore[i];
			if (back) {
				setGeometry(el, back);
			} else {
				// About the label's centre, like fitElements.
				scaleElement(el, s, (to[0] - from[0] * s) / 2, (to[1] - from[1] * s) / 2);
				if (isOnLabel(before[i], from)) keepOnLabel(el, to);
			}
			el.turn = { view: to, at: geometryOf(el), back: before[i] };
		});
	}
}

/** Scale an element by `s` about the origin and move it by (dx, dy). */
function scaleElement(el: DesignElement, s: number, dx: number, dy: number) {
	el.x = el.x * s + dx;
	el.y = el.y * s + dy;
	el.w *= s;
	el.h *= s;
	if (el.type === 'text' && !el.fit) el.size = Math.max(4, Math.round(el.size * s * 2) / 2);
	if (el.type === 'shape') el.thickness = Math.max(0.2, el.thickness * s);
	if (el.type === 'table') {
		el.size = Math.max(3, Math.round(el.size * s * 2) / 2);
		el.borderWidth = Math.max(0.15, el.borderWidth * s);
		el.padding *= s;
	}
}

const GEOMETRY_KEYS = ['x', 'y', 'w', 'h', 'size', 'thickness', 'borderWidth', 'padding'] as const;

/** Everything `scaleElement` changes. */
function geometryOf(el: DesignElement): ElementGeometry {
	const g: ElementGeometry = { x: el.x, y: el.y, w: el.w, h: el.h };
	if (el.type === 'text' || el.type === 'table') g.size = el.size;
	if (el.type === 'shape') g.thickness = el.thickness;
	if (el.type === 'table') {
		g.borderWidth = el.borderWidth;
		g.padding = el.padding;
	}
	return g;
}

function setGeometry(el: DesignElement, g: ElementGeometry) {
	const target = el as unknown as Record<string, number>;
	for (const k of GEOMETRY_KEYS) if (g[k] !== undefined) target[k] = g[k];
}

/** `g` (possibly read from a file) has finite numbers for exactly the fields `like` has. */
function isGeometryLike(g: unknown, like: ElementGeometry): g is ElementGeometry {
	if (!g || typeof g !== 'object') return false;
	const v = g as Record<string, unknown>;
	return GEOMETRY_KEYS.every((k) => (like[k] === undefined ? v[k] === undefined : typeof v[k] === 'number' && Number.isFinite(v[k]))) && (v.w as number) >= 0 && (v.h as number) >= 0;
}

const sameGeometry = (a: ElementGeometry, b: ElementGeometry) => GEOMETRY_KEYS.every((k) => Math.abs((a[k] ?? 0) - (b[k] ?? 0)) <= 1e-6);

const isOnLabel = (g: ElementGeometry, [w, h]: [number, number]) => g.x >= -1e-6 && g.y >= -1e-6 && g.x + g.w <= w + 1e-6 && g.y + g.h <= h + 1e-6;

/** Shrink (only when it is larger than the label) and move an element so it lies on the label. */
function keepOnLabel(el: DesignElement, [w, h]: [number, number]) {
	const k = Math.min(1, el.w > 0 ? w / el.w : 1, el.h > 0 ? h / el.h : 1);
	if (k < 1) scaleElement(el, k, (el.x + el.w / 2) * (1 - k), (el.y + el.h / 2) * (1 - k));
	el.x = Math.max(0, Math.min(el.x, w - el.w));
	el.y = Math.max(0, Math.min(el.y, h - el.h));
}

export const editor = new EditorStore();
