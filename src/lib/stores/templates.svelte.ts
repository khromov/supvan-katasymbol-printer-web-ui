import { isBarcodeFormat } from '../design/barcode';
import { newId, type DesignElement } from '../design/model';
import { FAMILY_NAMES } from '../printer/devices';
import type { Family, LabelSpec } from '../printer/types';
import { editor, nativeOrientation, type LabelDesign } from './editor.svelte';

const STORAGE_KEY = 'katasymbol-web:templates';
/** Marks an exported file holding one template. */
const FILE_KIND = 'katasymbol-web-template';
/** Marks an exported file holding all templates, as a `templates` array. */
const BUNDLE_KIND = 'katasymbol-web-templates';
const FILE_VERSION = 1;

export interface Template extends LabelDesign {
	id: string;
	name: string;
	/** Epoch ms of the last save. */
	savedAt: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** An optional field: absent, or of the right kind. */
const opt = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);
const isAlign = (v: unknown) => v === 'left' || v === 'center' || v === 'right';
const isValign = (v: unknown) => v === 'top' || v === 'middle' || v === 'bottom';

function isTableGrid(el: Record<string, unknown>): boolean {
	const { colWidths: cols, rowHeights: rows, cells } = el;
	if (!Array.isArray(cols) || !Array.isArray(rows) || !Array.isArray(cells)) return false;
	if (!cols.length || !rows.length || !cols.every(isNum) || !rows.every(isNum)) return false;
	const isSpan = (v: unknown) => isNum(v) && v >= 1;
	const isCell = (c: unknown) => isObj(c) && isStr(c.text) && isAlign(c.align) && opt(c.colSpan, isSpan) && opt(c.rowSpan, isSpan);
	return cells.length >= rows.length && cells.slice(0, rows.length).every((row) => Array.isArray(row) && row.length >= cols.length && row.every(isCell));
}

/**
 * The fields the editor and the renderer read without checking, per element type (the ones that
 * aren't optional in model.ts). A file that lacks one would open as a blank, broken page that
 * stays broken after a reload, so it is refused instead.
 */
function isElement(el: unknown): el is DesignElement {
	if (!isObj(el) || !isStr(el.id) || !el.id) return false;
	if (![el.x, el.y, el.w, el.h].every(isNum) || (el.w as number) < 0 || (el.h as number) < 0) return false;
	if (![0, 90, 180, 270].includes(el.rotation as number) || !opt(el.invert, isBool)) return false;
	switch (el.type) {
		case 'text':
			return (
				isStr(el.text) && isStr(el.font) && isNum(el.size) && isBool(el.bold) && isBool(el.italic) && opt(el.underline, isBool) &&
				isAlign(el.align) && isValign(el.valign) && isBool(el.fit) && isNum(el.lineHeight) &&
				opt(el.ditherEmoji, isBool) && opt(el.emojiGamma, isNum) && opt(el.emojiOutline, isBool) &&
				opt(el.path, (v) => v === 'arc' || v === 'ellipse') && opt(el.ringSide, (v) => v === 'top' || v === 'bottom') &&
				opt(el.tilt, isNum) && opt(el.bend, isNum) && opt(el.ringAngle, isNum) && opt(el.ringSpan, isNum)
			);
		case 'icon':
			return isStr(el.name) && isNum(el.strokeWidth);
		case 'shape':
			return (el.shape === 'rect' || el.shape === 'ellipse' || el.shape === 'line') && isNum(el.thickness) && isBool(el.fill) && isNum(el.radius) && opt(el.dashed, isBool);
		case 'qr':
			return isStr(el.value);
		case 'barcode':
			return isBarcodeFormat(el.format) && isStr(el.value) && isBool(el.showText);
		case 'image':
			return isStr(el.src) && isNum(el.threshold) && isBool(el.dither) && opt(el.colorAsBlack, isBool);
		case 'table':
			return isTableGrid(el) && isBool(el.border) && isNum(el.borderWidth) && isNum(el.padding) && isStr(el.font) && isNum(el.size) && isBool(el.bold) && isValign(el.valign);
		default:
			return false;
	}
}

/** A design read from storage or a file, or null when it isn't one this app can open. */
function parseDesign(v: unknown): LabelDesign | null {
	if (!isObj(v)) return null;
	const label = v.label as LabelSpec | undefined;
	if (!isObj(label) || !isStr(label.id) || !isNum(label.lengthMm) || !isNum(label.widthMm) || label.lengthMm <= 0 || label.widthMm <= 0) return null;
	// The drivers put these straight into print commands.
	if (![label.paperDirection, label.paperType, label.gap].every(isNum)) return null;
	const p = label.padding;
	if (!isObj(p) || ![p.top, p.bottom, p.left, p.right].every(isNum)) return null;
	const elements = v.elements;
	if (!Array.isArray(elements) || !elements.every(isElement)) return null;
	// The editor keys its lists by element id.
	if (new Set(elements.map((el) => el.id)).size !== elements.length) return null;
	const orientation = v.orientation === 'portrait' || v.orientation === 'landscape' ? v.orientation : nativeOrientation(label);
	// Older files have no family; one this app doesn't know is left out rather than passed on.
	const family = isStr(v.family) && Object.hasOwn(FAMILY_NAMES, v.family) ? (v.family as Family) : undefined;
	return { label, family, orientation, elements };
}

function load(): Template[] {
	try {
		const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
		if (!Array.isArray(raw)) return [];
		return raw.flatMap((t) => {
			const d = parseDesign(t);
			return d && typeof t.id === 'string' && typeof t.name === 'string' ? [{ ...d, id: t.id, name: t.name, savedAt: isNum(t.savedAt) ? t.savedAt : 0 }] : [];
		});
	} catch {
		return [];
	}
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** `base`, or `base (2)`, `base (3)`... when a template in `list` already has that name. */
function freeName(base: string, list: Template[]): string {
	let name = base;
	for (let i = 2; list.some((t) => sameName(t.name, name)); i++) name = `${base} (${i})`;
	return name;
}

function download(data: unknown, filename: string) {
	const blob = new Blob([JSON.stringify(data, null, '\t')], { type: 'application/json' });
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = filename;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Named label designs kept in this browser, plus export to / import from .json files. */
class TemplatesStore {
	list = $state<Template[]>(load());
	/** The templates dialog is showing. */
	open = $state(false);
	error = $state<string | null>(null);
	/** What the last import added, shown in the dialog. */
	notice = $state<string | null>(null);

	constructor() {
		// Follow what another tab of this app saves, renames or deletes.
		if (typeof window !== 'undefined') {
			window.addEventListener('storage', (e) => {
				if (e.key === STORAGE_KEY || e.key === null) this.list = load();
			});
		}
	}

	/** Newest first. */
	get sorted(): Template[] {
		return [...this.list].sort((a, b) => b.savedAt - a.savedAt);
	}

	byName(name: string): Template | undefined {
		return this.list.find((t) => sameName(t.name, name));
	}

	/**
	 * The stored list as it is right now. Every change starts from it, not from the copy read
	 * when the page loaded, so a change here can't erase what another tab has saved since.
	 */
	private fresh(): Template[] {
		this.list = load();
		return this.list;
	}

	private write(next: Template[]): boolean {
		this.notice = null;
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
		} catch {
			this.error = 'Browser storage is full (large images take the most room). Export templates to files and delete some here.';
			return false;
		}
		this.list = next;
		this.error = null;
		return true;
	}

	/** Save the current design under `name`, replacing a template with the same name. */
	save(name: string): boolean {
		name = name.trim();
		if (!name) return false;
		const list = this.fresh();
		const existing = list.find((t) => sameName(t.name, name));
		const t: Template = { ...editor.design, id: existing?.id ?? newId(), name, savedAt: Date.now() };
		return this.write(existing ? list.map((x) => (x.id === existing.id ? t : x)) : [...list, t]);
	}

	/** Replace a template's design with the current one, keeping its name. If another tab deleted it, it is saved anew. */
	overwrite({ id, name }: Template): boolean {
		const list = this.fresh();
		if (!list.some((t) => t.id === id)) return this.save(name);
		return this.write(list.map((t) => (t.id === id ? { ...editor.design, id, name: t.name, savedAt: Date.now() } : t)));
	}

	/** Rename a template. A name another template already has is refused, so names stay unique. */
	rename(id: string, name: string): boolean {
		name = name.trim();
		if (!name) return false;
		const list = this.fresh();
		if (list.some((t) => t.id !== id && sameName(t.name, name))) {
			this.notice = null;
			this.error = `There is already a template named "${name}", so the name was not changed.`;
			return false;
		}
		return this.write(list.map((t) => (t.id === id ? { ...t, name } : t)));
	}

	remove(id: string) {
		this.write(this.fresh().filter((t) => t.id !== id));
	}

	/** Delete these templates. What another tab saved since they were listed stays, under a new name or an old one. */
	removeAll(listed: Template[]) {
		const savedAt = new Map(listed.map((t) => [t.id, t.savedAt]));
		this.write(this.fresh().filter((t) => savedAt.get(t.id) !== t.savedAt));
	}

	/** Open a template in the editor (undo brings the previous design back). */
	apply(id: string) {
		const t = this.list.find((x) => x.id === id);
		if (!t) return;
		editor.loadDesign(JSON.parse(JSON.stringify(t)));
		this.open = false;
	}

	/** Download a design as a .json file. */
	exportFile(design: LabelDesign, name: string) {
		// Only the design: a saved template passed here also carries its own id, name and date.
		const { label, family, orientation, elements } = design;
		const data = { kind: FILE_KIND, version: FILE_VERSION, name, savedAt: Date.now(), family, label, orientation, elements };
		download(data, `${name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'label'}.katasymbol.json`);
	}

	/** Download every template in one .json file, for a backup or to move them to another browser. */
	exportAll() {
		const list = this.sorted.map(({ name, savedAt, family, label, orientation, elements }) => ({ name, savedAt, family, label, orientation, elements }));
		const d = new Date();
		const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
		download({ kind: BUNDLE_KIND, version: FILE_VERSION, savedAt: Date.now(), templates: list }, `templates-${day}.katasymbol.json`);
	}

	/**
	 * Read an exported file. One template is added (with a new name if the name is taken) and
	 * opened; it still opens when storage is full, only keeping it fails. A file with all templates
	 * is added to the list without touching the label being edited.
	 */
	async importFile(file: File): Promise<void> {
		this.notice = null;
		let data: Record<string, unknown>;
		try {
			data = JSON.parse(await file.text());
		} catch {
			this.error = `${file.name} isn't a template file.`;
			return;
		}
		const ours = isObj(data) && (data.kind === FILE_KIND || data.kind === BUNDLE_KIND);
		if (ours && isNum(data.version) && data.version > FILE_VERSION) {
			this.error = `${file.name} was saved by a newer version of this app, which this version can't open.`;
			return;
		}
		if (ours && data.kind === BUNDLE_KIND) return this.importAll(data, file.name);
		const design = ours ? parseDesign(data) : null;
		if (!design) {
			this.error = `${file.name} isn't a template file from this app.`;
			return;
		}
		const base = (isStr(data.name) && data.name.trim()) || file.name.replace(/(\.katasymbol)?\.json$/i, '').trim() || 'Template';
		const list = this.fresh();
		const t: Template = { ...design, id: newId(), name: freeName(base, list), savedAt: Date.now() };
		const kept = this.write([...list, t]);
		editor.loadDesign(JSON.parse(JSON.stringify(design)));
		// Keep the dialog up to show why it wasn't kept.
		if (kept) this.open = false;
	}

	/**
	 * Add every template of an "all templates" file, keeping the ones already here: a taken name
	 * gets a number. Entries this app can't open are skipped and counted.
	 */
	private importAll(data: Record<string, unknown>, fileName: string) {
		const items: unknown[] = Array.isArray(data.templates) ? data.templates : [];
		const next = [...this.fresh()];
		let added = 0;
		for (const item of items) {
			const design = parseDesign(item);
			if (!design) continue;
			const { name, savedAt } = item as { name?: unknown; savedAt?: unknown };
			const base = (typeof name === 'string' && name.trim()) || 'Template';
			next.push({ ...design, id: newId(), name: freeName(base, next), savedAt: isNum(savedAt) ? savedAt : Date.now() });
			added++;
		}
		if (!added) {
			this.error = `${fileName} has no templates this app can open.`;
			return;
		}
		if (!this.write(next)) return;
		const skipped = items.length - added;
		this.notice = `Added ${added} ${added === 1 ? 'template' : 'templates'} from ${fileName}.${skipped ? ` ${skipped} couldn't be read.` : ''}`;
	}
}

export const templates = new TemplatesStore();
