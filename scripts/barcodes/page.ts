/** Browser side of scripts/test-barcodes.ts, imported into the running app for its fonts and renderer. */
import { layoutBarcode, type BarcodeFormat } from '../../src/lib/design/barcode';
import { makeBarcode, type BarcodeElement } from '../../src/lib/design/model';
import { renderBitmap } from '../../src/lib/design/render';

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
	const quarter = el.rotation === 90 || el.rotation === 270;
	const layout = layoutBarcode(el, quarter ? h : w, job.dpmm);
	const out = { width: bmp.width, height: bmp.height, dots: bmp.data.join('') };
	if ('error' in layout) return { ...out, error: layout.error };
	return { ...out, module: layout.dots, bars: layout.bars, text: layout.text, lead: layout.lead, modules: layout.modules };
}
