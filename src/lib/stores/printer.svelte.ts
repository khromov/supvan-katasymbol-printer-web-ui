import {
	bluetoothAvailable,
	familyFromBluetoothName,
	grantedBluetoothPort,
	grantedPrinter,
	openBlePrinter,
	openBluetoothPrinter,
	requestBlePrinter,
	webBluetoothSupported,
	openPrinter,
	PrinterError,
	requestBluetoothPort,
	requestPrinter,
	webHidSupported,
	webSerialSupported,
	type Bitmap,
	type DeviceModel,
	type LabelSpec,
	type MediaInfo,
	type PrintProgress,
	type PrinterDriver,
	type PrinterStatus
} from '../printer';
import { T15_PRINT_DOTS } from '../printer/families/t15';
import { E11_END_MARGIN_MM, E11_PRINT_DOTS } from '../printer/families/e11';
import { E12_HEAD_DOTS } from '../printer/families/e12';
import { SP_HEAD_DOTS } from '../printer/families/sp';
import { familyOptions } from '../printer/options';
import type { Family } from '../printer/types';
import { detectPlatform } from '../platform';

const FAMILY_KEY = 'katasymbol-web:family';
const LINK_KEY = 'katasymbol-web:link';
const FLIP_KEY = 'katasymbol-web:flip-orientation';
/** Protocol logging (Bluetooth frames) when the page URL has ?debug. */
const DEBUG = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

/** usb = WebHID, ble = Web Bluetooth (GATT), bluetooth = classic SPP over Web Serial. */
type Link = 'usb' | 'ble' | 'bluetooth';
/** ?bt=serial forces classic Bluetooth (Web Serial) instead of Bluetooth LE. */
const FORCE_SERIAL_BT = typeof location !== 'undefined' && new URLSearchParams(location.search).get('bt') === 'serial';

function readLink(): Link {
	try {
		const l = localStorage.getItem(LINK_KEY);
		return l === 'bluetooth' || l === 'ble' ? l : 'usb';
	} catch {
		return 'usb';
	}
}

function saveLink(link: Link) {
	try {
		localStorage.setItem(LINK_KEY, link);
	} catch {
		// ignore
	}
}
const DEFAULT_DPMM: Record<Family, number> = { t5080: 8, sp: 11.8, tp: 11.3, tp86a: 11.3, g: 8, t15: 8, e11: 8, e12: 8 };

function readFlip(): boolean {
	try {
		return localStorage.getItem(FLIP_KEY) === '1';
	} catch {
		return false;
	}
}

function readFamily(): Family {
	try {
		const f = localStorage.getItem(FAMILY_KEY);
		return f && f in DEFAULT_DPMM ? (f as Family) : 't5080';
	} catch {
		return 't5080';
	}
}

type ConnState = 'disconnected' | 'connecting' | 'ready' | 'printing';

const trimDots = (m: string) => m.replace(/\.+$/, '');

/** Plain-language message for a failed Bluetooth connection. */
function bluetoothErrorMessage(e: unknown): string {
	const raw = (e as Error)?.message ?? String(e);
	if ((e as PrinterError)?.code === 'unsupported') return raw;
	if (/open/i.test(raw) && /serial port/i.test(raw))
		return "Couldn't open a Bluetooth connection to the printer. Check that it's switched on, paired with this computer and not connected to a phone. On a Mac, forgetting the printer in Bluetooth settings and pairing it again usually helps.";
	if ((e as PrinterError)?.code === 'timeout')
		return "The printer didn't answer over Bluetooth. Check that it's switched on and not connected to another device, then try again.";
	return `Couldn't connect over Bluetooth: ${trimDots(raw)}.`;
}

/**
 * Desktop Linux: Chrome can't ask BlueZ for an LE connection, so BlueZ may connect these dual-mode
 * printers over classic Bluetooth, where Web Bluetooth fails (issue #14). Point to Web Serial
 * instead, except for the E11 and E12, which only have LE.
 */
function linuxSerialHint(deviceName: string | undefined): string {
	if (!deviceName || detectPlatform() !== 'linux' || /CrOS/.test(navigator.userAgent) || !webSerialSupported()) return '';
	const family = familyFromBluetoothName(deviceName);
	if (family !== 't5080' && family !== 't15') return '';
	// The whole address, because the page may already have a query (?quick, ?debug).
	const url = new URL(location.href);
	url.searchParams.set('bt', 'serial');
	return ` If it keeps failing on Linux, pair the printer in your Bluetooth settings, restart the browser and open ${url.href}`;
}

/** Plain-language message for a failed Bluetooth LE (Web Bluetooth) connection. */
function bleErrorMessage(e: unknown, deviceName?: string): string {
	const err = e as Error & { code?: string };
	const raw = err?.message ?? String(e);
	if (err?.code === 'unsupported') return raw;
	if (/adapter|bluetooth is (off|disabled)|not available/i.test(raw))
		return 'Bluetooth is turned off or unavailable on this device. Turn it on and try again.';
	if (err?.name === 'NotFoundError' || /no services matching/i.test(raw))
		return "This printer doesn't offer a Bluetooth LE service the app knows. Make sure it's a T50/T80, E10/T10-series, E16, E11 or E12 printer, or try USB." + linuxSerialHint(deviceName);
	if (err?.name === 'NetworkError' || /gatt|connect/i.test(raw))
		return "Couldn't connect to the printer over Bluetooth. Check that it's switched on, close the Katasymbol or SUPRINT app on other phones or tablets, and try again." + linuxSerialHint(deviceName);
	if (err?.code === 'timeout')
		return "The printer didn't answer over Bluetooth. Switch it off and on again, then retry.";
	return `Couldn't connect over Bluetooth: ${trimDots(raw)}.`;
}

/** Plain-language message for a failed USB connection. */
function usbErrorMessage(e: unknown): string {
	const raw = (e as Error)?.message ?? String(e);
	if (/failed to open/i.test(raw))
		return "Couldn't open the printer over USB. Close other apps that might be using it (like KatasymbolEditor), then reconnect the cable and try again.";
	return `Couldn't connect over USB: ${trimDots(raw)}.`;
}

const STATUS_INTERVAL = 2500;
const MEDIA_INTERVAL = 6000;

class PrinterStore {
	supported = webHidSupported();
	/** Web Bluetooth (BLE): desktop Chrome/Edge, Android Chrome, Bluefy on iOS. */
	bleSupported = webBluetoothSupported();
	/** Web Serial (classic Bluetooth SPP): desktop Chrome/Edge, Android Chrome. */
	serialBtSupported = webSerialSupported();
	bluetoothSupported = this.bleSupported || this.serialBtSupported;
	debug = DEBUG;
	/** Connection used by the current printer. */
	link = $state<Link | null>(null);
	/** Recent protocol lines (only collected with ?debug). */
	log = $state<string[]>([]);
	state = $state<ConnState>('disconnected');
	model = $state<DeviceModel | null>(null);
	status = $state<PrinterStatus | null>(null);
	media = $state<MediaInfo | null>(null);
	progress = $state<PrintProgress | null>(null);
	error = $state<string | null>(null);
	/** Technical detail behind `error` (the raw browser/driver message), if different. */
	errorDetail = $state<string | null>(null);
	lastPrintOk = $state(false);
	/** Family to design for while no printer is connected. */
	preferredFamily = $state<Family>(readFamily());
	/**
	 * Advanced: print the design turned 90 degrees onto the head (the label's other paper direction),
	 * to correct a printer that gets the orientation wrong. Only where familyOptions offers it; the
	 * design and its preview stay as they are.
	 */
	flipOrientation = $state(readFlip());

	private driver: PrinterDriver | null = null;
	private transport: { close(): Promise<void> } | null = null;
	private device: HIDDevice | null = null;
	private port: SerialPort | null = null;
	private bleDevice: BluetoothDevice | null = null;
	private pollTimer: ReturnType<typeof setTimeout> | null = null;
	private lastMediaAt = 0;
	private polling = false;
	private abort: AbortController | null = null;

	get connected() {
		return this.state === 'ready' || this.state === 'printing';
	}

	get dpmm() {
		return this.driver?.dpmm ?? this.model?.dpmm ?? DEFAULT_DPMM[this.family];
	}

	get family(): Family {
		return this.model?.family ?? this.preferredFamily;
	}

	setPreferredFamily(f: Family) {
		this.preferredFamily = f;
		try {
			localStorage.setItem(FAMILY_KEY, f);
		} catch {
			// ignore
		}
	}

	setFlipOrientation(on: boolean) {
		this.flipOrientation = on;
		try {
			localStorage.setItem(FLIP_KEY, on ? '1' : '0');
		} catch {
			// ignore
		}
	}

	canvasSize(label: LabelSpec) {
		return (
			this.driver?.canvasSize(label) ?? {
				width: Math.round(label.lengthMm * this.dpmm),
				height: Math.round(label.widthMm * this.dpmm)
			}
		);
	}

	/**
	 * Strips of `label` the print head can't reach, `mm` wide on both sides of the across-head axis
	 * (the design's x axis when `acrossX`): the T50/T80 crop that axis to the head width, the
	 * E10/T10 series and the E11 print the middle 88 dots of their 96-dot head, the E12 all 96. The
	 * E11 also feeds the first and last `endMm` of a label blank (the ends of the other axis). Null
	 * when all of it prints.
	 */
	unprintable(label: LabelSpec): { acrossX: boolean; mm: number; endMm?: number } | null {
		const family = this.family;
		const headDots =
			family === 't15'
				? T15_PRINT_DOTS
				: family === 'e11'
					? E11_PRINT_DOTS
					: family === 'e12'
						? E12_HEAD_DOTS
						: family === 't5080'
							? (this.model?.headDots ?? 384)
							: 0;
		if (!headDots) return null;
		const dpmm = this.model?.dpmm ?? 8;
		const acrossX = label.paperDirection !== 0;
		const acrossMm = acrossX ? label.lengthMm : label.widthMm;
		const mm = Math.max(0, (acrossMm * dpmm - headDots) / dpmm / 2);
		const endMm = family === 'e11' ? E11_END_MARGIN_MM : 0;
		return mm > 0 || endMm > 0 ? { acrossX, mm, ...(endMm ? { endMm } : {}) } : null;
	}

	/**
	 * What stays blank along each edge of `label` (as it comes, not turned), in mm: the strips from
	 * `unprintable`, and on the SP and G series the label's padding, which their drivers cut off, plus
	 * what is wider than the head. The SP prints 2 mm into the padding at the far end of the tape.
	 */
	blankEdges(label: LabelSpec): LabelSpec['padding'] {
		const p = label.padding;
		if (this.family === 'sp') {
			const head = SP_HEAD_DOTS / this.dpmm;
			if (label.paperDirection !== 0) return { left: Math.max(0, label.lengthMm - p.right - head), right: p.right, top: p.top, bottom: Math.max(0, p.bottom - 2) };
			const side = Math.max(0, (label.widthMm - head) / 2);
			return { left: p.left, right: Math.max(0, p.right - 2), top: side, bottom: side };
		}
		if (this.family === 'g') {
			const head = this.model ? this.model.headDots / this.dpmm : Infinity;
			const side = Math.max(0, (label.widthMm - p.top - p.bottom - head) / 2);
			return { ...p, top: p.top + side, bottom: p.bottom + side };
		}
		const dead = this.unprintable(label);
		const [across, along] = [dead?.mm ?? 0, dead?.endMm ?? 0];
		const [x, y] = dead?.acrossX ? [across, along] : [along, across];
		return { left: x, right: x, top: y, bottom: y };
	}

	setError(message: string | null, detail: string | null = null) {
		this.error = message;
		this.errorDetail = message && detail && detail !== message ? detail : null;
	}

	addLog(line: string) {
		if (!this.debug) return;
		const t = new Date().toISOString().slice(11, 23);
		this.log = [...this.log.slice(-299), `${t} ${line}`];
	}

	init() {
		if (this.serialBtSupported) {
			navigator.serial.addEventListener('disconnect', (e) => {
				if (e.target === this.port) this.teardown('Bluetooth printer disconnected');
			});
		}
		if (this.supported) {
			navigator.hid.addEventListener('disconnect', (e) => {
				if (e.device === this.device) this.teardown('Printer disconnected');
			});
			navigator.hid.addEventListener('connect', () => {
				if (this.state === 'disconnected') void this.autoConnect();
			});
		}
		void this.autoConnect();
	}

	/** Reconnect to an already-granted printer, preferring the link used last time. */
	async autoConnect() {
		try {
			const link = readLink();
			if (link === 'ble' && this.bleSupported && !FORCE_SERIAL_BT && 'getDevices' in navigator.bluetooth) {
				// Only where the browser lets pages reuse granted devices (not every Chrome has it).
				const known = (await navigator.bluetooth.getDevices()).find((d) => d.name?.startsWith('T0'));
				if (known) return await this.openBle(known, true);
			}
			if (link === 'bluetooth' && this.serialBtSupported) {
				const port = await grantedBluetoothPort();
				if (port) return await this.openBluetooth(port, true);
			}
			if (!this.supported) return;
			const d = await grantedPrinter();
			if (d) await this.open(d);
		} catch (e) {
			console.warn('auto connect failed', e);
		}
	}

	/** Connect over Bluetooth: LE (Web Bluetooth) where available, else classic (Web Serial). */
	async connectBluetooth() {
		if (this.bleSupported && !FORCE_SERIAL_BT) return this.connectBle();
		this.setError(null);
		try {
			await this.openBluetooth(await requestBluetoothPort());
		} catch (e) {
			if ((e as Error)?.name === 'NotFoundError') return; // chooser dismissed
			this.setError((e as Error).message);
			this.state = 'disconnected';
		}
	}

	async connectBle() {
		this.setError(null);
		let device: BluetoothDevice;
		try {
			// Called straight from the click so the chooser keeps its user gesture.
			device = await requestBlePrinter();
		} catch (e) {
			const err = e as Error;
			if (err?.name === 'NotFoundError' && !/adapter|not available/i.test(err.message)) {
				// Chooser dismissed, unless the reason is that Bluetooth is off.
				if ((await bluetoothAvailable()) === false) this.setError(bleErrorMessage(new Error('Bluetooth adapter not available')));
				return;
			}
			this.setError(bleErrorMessage(e), err?.message);
			return;
		}
		await this.openBle(device);
	}

	private async openBle(device: BluetoothDevice, quiet = false) {
		if (this.connected) await this.disconnect();
		this.state = 'connecting';
		this.setError(null);
		this.addLog(`connecting over Bluetooth LE to ${device.name ?? device.id}`);
		try {
			const { model, driver, transport } = await openBlePrinter(device, this.debug);
			this.addLog(`${model.name}: ${transport.summary}`);
			driver.channel.log = (line) => this.addLog(line);
			device.addEventListener('gattserverdisconnected', () => {
				if (this.bleDevice === device) this.teardown('Bluetooth printer disconnected');
			});
			this.bleDevice = device;
			this.model = model;
			this.driver = driver;
			this.transport = transport;
			this.link = 'ble';
			saveLink('ble');
			this.state = 'ready';
			this.lastMediaAt = 0;
			await this.poll();
		} catch (e) {
			this.addLog(`connect failed: ${(e as Error).message}`);
			this.state = 'disconnected';
			this.model = null;
			if (!quiet) this.setError(bleErrorMessage(e, device.name), (e as Error).message);
		}
	}

	private async openBluetooth(port: SerialPort, quiet = false) {
		if (this.connected) await this.disconnect();
		this.state = 'connecting';
		this.setError(null);
		this.addLog('opening Bluetooth serial port');
		try {
			const { model, driver, transport } = await openBluetoothPrinter(port, this.debug);
			driver.channel.log = (line) => this.addLog(line);
			this.port = port;
			this.model = model;
			this.driver = driver;
			this.transport = transport;
			this.link = 'bluetooth';
			saveLink('bluetooth');
			this.state = 'ready';
			this.lastMediaAt = 0;
			await this.poll();
		} catch (e) {
			this.addLog(`connect failed: ${(e as Error).message}`);
			this.state = 'disconnected';
			this.model = null;
			if (!quiet) this.setError(bluetoothErrorMessage(e), (e as Error).message);
		}
	}

	async connect() {
		this.setError(null);
		try {
			const d = await requestPrinter();
			if (d) await this.open(d);
		} catch (e) {
			if ((e as Error)?.name === 'NotFoundError') return; // chooser dismissed
			this.addLog(`connect failed: ${(e as Error).message}`);
			this.setError((e as Error).message);
			this.state = 'disconnected';
		}
	}

	private async open(device: HIDDevice) {
		if (this.connected) await this.disconnect();
		this.state = 'connecting';
		this.setError(null);
		try {
			const { model, driver, transport } = await openPrinter(device);
			this.device = device;
			this.model = model;
			this.driver = driver;
			this.transport = transport;
			this.link = 'usb';
			saveLink('usb');
			this.state = 'ready';
			this.lastMediaAt = 0;
			await this.poll();
		} catch (e) {
			this.setError(usbErrorMessage(e), (e as Error).message);
			this.state = 'disconnected';
			this.model = null;
		}
	}

	async disconnect() {
		this.stopPolling();
		this.abort?.abort();
		const t = this.transport;
		this.teardown(null);
		await t?.close().catch(() => {});
	}

	private teardown(error: string | null) {
		this.stopPolling();
		this.driver = null;
		this.transport = null;
		this.device = null;
		this.port = null;
		this.bleDevice = null;
		this.link = null;
		this.model = null;
		this.status = null;
		this.media = null;
		this.progress = null;
		this.state = 'disconnected';
		this.setError(error);
	}

	private stopPolling() {
		if (this.pollTimer) clearTimeout(this.pollTimer);
		this.pollTimer = null;
	}

	private schedulePoll() {
		this.stopPolling();
		if (this.state === 'ready') this.pollTimer = setTimeout(() => void this.poll(), STATUS_INTERVAL);
	}

	/** Refresh status (and periodically the loaded media) while idle. */
	async poll() {
		const driver = this.driver;
		if (!driver || this.state !== 'ready' || this.polling) return;
		this.polling = true;
		try {
			this.status = await driver.getStatus();
			if (driver.readMedia && Date.now() - this.lastMediaAt > MEDIA_INTERVAL && !this.status.printing) {
				this.lastMediaAt = Date.now();
				this.media = await driver.readMedia();
			}
		} catch (e) {
			console.warn('status poll failed', e);
		} finally {
			this.polling = false;
			this.schedulePoll();
		}
	}

	/** Stop a job the printer is still running (e.g. left over from an interrupted print). */
	async stopPrinter() {
		const driver = this.driver;
		if (!driver?.stop || this.state !== 'ready') return;
		this.stopPolling();
		while (this.polling) await new Promise((r) => setTimeout(r, 20));
		try {
			await driver.stop();
		} catch (e) {
			this.setError((e as Error).message);
		} finally {
			void this.poll();
		}
	}

	/** `hasBarcode`: the pages have a barcode on them, which the SP series is told (see SpPrintOptions). */
	async print(pages: Bitmap[], label: LabelSpec, opts: { density: number; copies: number; cutType?: number; offsetX?: number; offsetY?: number; hasBarcode?: boolean }) {
		const driver = this.driver;
		if (!driver) throw new PrinterError('Connect a printer first', 'disconnected');
		if (this.state === 'printing') throw new PrinterError('Already printing', 'busy');
		this.stopPolling();
		// Let an in-flight poll finish so no status request interleaves with the print job.
		while (this.polling) await new Promise((r) => setTimeout(r, 20));
		this.state = 'printing';
		this.setError(null);
		this.lastPrintOk = false;
		this.abort = new AbortController();
		// Flip orientation swaps the paper direction for this job only.
		const flip = this.flipOrientation && !!familyOptions(this.family, label).flipOrientation;
		if (flip) this.addLog('printing with flipped orientation');
		try {
			await driver.print(pages, flip ? { ...label, paperDirection: label.paperDirection === 0 ? 1 : 0 } : label, {
				...opts,
				signal: this.abort.signal,
				onProgress: (p) => (this.progress = p)
			});
			this.lastPrintOk = true;
		} catch (e) {
			const err = e as PrinterError;
			this.setError(err.code === 'cancelled' ? 'Printing cancelled' : err.message);
			throw e;
		} finally {
			this.abort = null;
			if (this.state === 'printing') this.state = 'ready';
			this.progress = null;
			this.lastMediaAt = 0;
			void this.poll();
		}
	}

	cancel() {
		this.abort?.abort();
	}
}

export const printer = new PrinterStore();
