/**
 * Browser side of scripts/test-roundtrip.ts, imported into the running app: it shares the app's
 * stores and reads the pixels off the stage's own canvas.
 */
import { flushSync } from 'svelte';
import { renderBitmap } from '../../src/lib/design/render';
import { editor, type LabelDesign } from '../../src/lib/stores/editor.svelte';
import { templates } from '../../src/lib/stores/templates.svelte';
import { CASES } from './cases';

export interface Shot {
	width: number;
	height: number;
	/** RGBA rows, deflated, as base64. */
	pixels: string;
}
/** The stage in each of its looks: the printed dots, the smooth preview, and the dots after switching orientation. */
export interface Views {
	dots: Shot;
	smooth: Shot;
	switched: Shot;
}

/** The stage didn't draw the design; `dots` is what it was still showing. */
export interface Stuck {
	stuck: true;
	dots: Shot;
}

/** How long the stage gets to redraw after a change. */
const REDRAW_MS = 4000;

let canvas: HTMLCanvasElement;
let draws = 0;
let observer: MutationObserver;

/** Wait for the next frame. A page Chrome treats as hidden gets none, which would look like the app being stuck. */
async function frame() {
	await Promise.race([new Promise((r) => requestAnimationFrame(r)), new Promise((r) => setTimeout(r, 1000))]);
	if (document.hidden) throw new Error('Chrome stopped drawing this page (hidden)');
}

/** The stage sets its canvas size on every redraw, right before drawing in the same step. */
const drawCount = () => (draws += observer.takeRecords().length);

/** Wait until the stage has drawn the state the stores are in now; false when it never does. */
async function redraws(): Promise<boolean> {
	const before = drawCount();
	flushSync();
	const end = performance.now() + REDRAW_MS;
	while (drawCount() === before) {
		if (performance.now() > end) return false;
		await frame();
	}
	return true;
}

async function redrawn() {
	if (!(await redraws())) throw new Error('the stage never redrew');
}

/** Wait for the app to be up and its first drawing to be done. */
export async function ready() {
	canvas = document.querySelector<HTMLCanvasElement>('.stage canvas')!;
	if (!canvas) throw new Error('No stage canvas: is the full studio showing?');
	observer = new MutationObserver((records) => (draws += records.length));
	observer.observe(canvas, { attributes: true, attributeFilter: ['width'] });
	for (let quiet = 0, seen = draws; quiet < 10; quiet++) {
		await frame();
		if (drawCount() !== seen) [quiet, seen] = [0, draws];
	}
}

async function shot(): Promise<Shot> {
	const { width, height } = canvas;
	const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
	const deflated = await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'))).bytes();
	return { width, height, pixels: deflated.toBase64() };
}

async function setMode(label: 'Print dots' | 'Smooth') {
	const button = [...document.querySelectorAll<HTMLButtonElement>('.stage button')].find((b) => b.textContent?.trim() === label);
	if (!button) throw new Error(`No "${label}" button on the stage`);
	button.click();
	await redrawn();
}

/**
 * Every view of the design just opened or built; leaves it in the other orientation. When the stage
 * never draws the design, only what it still shows instead.
 */
async function views(): Promise<Views | Stuck> {
	if (!(await redraws())) return { stuck: true, dots: await shot() };
	const dots = await shot();
	await setMode('Smooth');
	const smooth = await shot();
	await setMode('Print dots');
	editor.setOrientation(editor.orientation === 'portrait' ? 'landscape' : 'portrait');
	await redrawn();
	return { dots, smooth, switched: await shot() };
}

export const caseNames = () => CASES.map((c) => c.name);

/** Build a case, keep it as a template, export it to a file and return how it looks. */
export async function exportCase(name: string): Promise<Views | Stuck> {
	await CASES.find((c) => c.name === name)!.build();
	if (!templates.save(name)) throw new Error(templates.error ?? 'not saved');
	templates.exportFile(editor.design, name);
	return views();
}

export const exportAll = () => templates.exportAll();

/**
 * Print every element of an exported design, then again with all fonts loaded: how many dots of each
 * differ. In a page that has drawn nothing else yet, the first print has only the fonts it asked for.
 */
export async function fontDiffs(json: string): Promise<number[]> {
	const { label, elements }: LabelDesign = JSON.parse(json);
	const print = async () => {
		const out: Uint8Array[] = [];
		for (const el of elements) out.push((await renderBitmap({ elements: [el] }, label.lengthMm, label.widthMm, label.lengthMm * 8, label.widthMm * 8, 8)).data);
		return out;
	};
	const first = await print();
	await Promise.all([...document.fonts].map((f) => f.load()));
	return (await print()).map((dots, i) => dots.reduce((n, v, j) => n + (v !== first[i][j] ? 1 : 0), 0));
}

async function importText(json: string, fileName: string) {
	await templates.importFile(new File([json], fileName, { type: 'application/json' }));
	if (templates.error) throw new Error(templates.error);
}

/** Import a file with one template, which opens it, and return how it looks. */
export async function importOne(json: string, fileName: string): Promise<Views | Stuck> {
	await importText(json, fileName);
	return views();
}

/**
 * Import a file with one template and return only the dots and, when asked, the dots after
 * switching orientation; or why the app refused the file (a damaged one may lack a required field).
 */
export async function importDamaged(json: string, fileName: string, switchToo: boolean): Promise<{ dots: Shot; switched?: Shot } | { refused: string }> {
	await templates.importFile(new File([json], fileName, { type: 'application/json' }));
	if (templates.error) return { refused: templates.error };
	await redrawn();
	const dots = await shot();
	templates.remove(templates.list[templates.list.length - 1].id);
	if (!switchToo) return { dots };
	editor.setOrientation(editor.orientation === 'portrait' ? 'landscape' : 'portrait');
	await redrawn();
	return { dots, switched: await shot() };
}

/** Import a file with all templates and return the names it added. */
export async function importAll(json: string, fileName: string): Promise<string[]> {
	await importText(json, fileName);
	return templates.list.map((t) => t.name);
}

/** Open an imported template from the list, as the dialog does, and return how it looks. */
export async function openTemplate(name: string): Promise<Views | Stuck> {
	const t = templates.byName(name);
	if (!t) throw new Error('not in the list after importing');
	templates.apply(t.id);
	return views();
}
