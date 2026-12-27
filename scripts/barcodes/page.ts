/** Browser side of scripts/test-barcodes.ts, imported into the running app: it shares the app's stores, fonts and renderer. */
import { layoutBarcode, type BarcodeFormat } from '../../src/lib/design/barcode';
import { contentSize, makeBarcode, type BarcodeElement } from '../../src/lib/design/model';
import { renderBitmap } from '../../src/lib/design/render';
import type { Family, LabelSpec, PrinterDriver } from '../../src/lib/printer/types';
import { editor, type Orientation } from '../../src/lib/stores/editor.svelte';
import { printer } from '../../src/lib/stores/printer.svelte';

export interface Job {
	format: BarcodeFormat;
	value: string;
	/** Size of the label and place of the code on it, in mm. */
	label: [w: number, h: number];
	box: [x: number, y: number, w: number, h: number];
	dpmm: number;
	patch?: Partial<BarcodeElement>;
}

export interface Printed {
	width: number;
	height: number;
	/** One character per dot, row by row: '1' prints. */
	dots: string;
	/** What the app says about the code: its error, or its modules and their width in dots. */
	error?: string;
	module?: number;
	bars?: string;
	text?: string;
	lead?: number;
	modules?: number;
}

/** The dots the app sends to the printer for a label with one bar code. */
export async function print(job: Job): Promise<Printed> {
	const [x, y, w, h] = job.box;
	const el: BarcodeElement = { ...makeBarcode(...job.label, job.format), x, y, w, h, value: job.value, ...job.patch };
	const [W, H] = job.label;
	const bmp = await renderBitmap({ elements: [el] }, W, H, Math.round(W * job.dpmm), Math.round(H * job.dpmm), job.dpmm);
	const layout = layoutBarcode(el, contentSize(el), job.dpmm);
	const out = { width: bmp.width, height: bmp.height, dots: bmp.data.join('') };
	if ('error' in layout) return { ...out, error: layout.error };
	return { ...out, module: layout.dots, bars: layout.bars, text: layout.text, lead: layout.lead, modules: layout.modules };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bitmap = (b: { width: number; height: number; data: Uint8Array }) => ({ width: b.width, height: b.height, dots: b.data.join('') });

/** Put one bar code on a label in the editor, as if designed for a printer of `family`, and select it. */
export async function design(family: Family, label: LabelSpec, orientation: Orientation, el: Partial<BarcodeElement>) {
	printer.setPreferredFamily(family);
	editor.loadDesign({ label, family, orientation, elements: [] });
	editor.add({ ...makeBarcode(editor.view.lengthMm, editor.view.widthMm), ...el });
	await wait(30);
}

/** What the inspector says about the selected bar code. */
export const notes = () => [...document.querySelectorAll('.inspector .note')].map((n) => n.textContent!.trim());

/**
 * Press the Print button with a stand-in for the printer; the pages and options it is given. The pages
 * are what every driver starts from.
 */
export async function pressPrint(): Promise<{ page: { width: number; height: number; dots: string }; hasBarcode: unknown }> {
	const given = new Promise<{ page: { width: number; height: number; dots: string }; hasBarcode: unknown }>((resolve, reject) => {
		setTimeout(() => reject(new Error('nothing was sent to the printer')), 5000);
		const standIn = {
			family: printer.family,
			dpmm: printer.dpmm,
			canvasSize: (l: LabelSpec) => ({ width: Math.round(l.lengthMm * printer.dpmm), height: Math.round(l.widthMm * printer.dpmm) }),
			getStatus: async () => ({ errors: [], warnings: [], printing: false }),
			print: async ([page]: Parameters<PrinterDriver['print']>[0], _label: LabelSpec, opts: object) => resolve({ page: bitmap(page), hasBarcode: (opts as { hasBarcode?: unknown }).hasBarcode })
		};
		const store = printer as unknown as { driver: unknown; state: string };
		store.driver = standIn;
		store.state = 'ready';
	});
	await wait(50);
	[...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.trim() === 'Print label')!.click();
	try {
		return await given;
	} finally {
		await wait(50);
		const store = printer as unknown as { driver: unknown; state: string; stopPolling(): void };
		store.stopPolling();
		store.driver = null;
		store.state = 'disconnected';
	}
}

/** Type into the content field (unless `typed` is null), then choose another format; the content afterwards. */
export async function switchFormat(typed: string | null, ...formats: BarcodeFormat[]): Promise<string> {
	const set = async (sel: string, value: string, event: string) => {
		const field = document.querySelector<HTMLInputElement>(sel)!;
		field.value = value;
		field.dispatchEvent(new Event(event, { bubbles: true }));
		await wait(30);
	};
	if (typed !== null) await set('.inspector input[aria-describedby="barcode-hint"]', typed, 'input');
	for (const f of formats) await set('.inspector select', f, 'change');
	return (editor.selected as BarcodeElement).value;
}

/** Height and explanation of a bar code after its label is swapped for a much smaller one. */
export async function shrink(from: LabelSpec, to: LabelSpec, el: Partial<BarcodeElement>): Promise<{ h: number; notes: string[]; ink: boolean }> {
	await design('t5080', from, 'landscape', el);
	editor.setLabel(to, false);
	await wait(30);
	const v = editor.view;
	const bmp = await renderBitmap({ elements: JSON.parse(JSON.stringify(editor.elements)) }, v.lengthMm, v.widthMm, v.lengthMm * 8, v.widthMm * 8, 8);
	return { h: editor.elements[0].h, notes: notes(), ink: bmp.data.includes(1) };
}
