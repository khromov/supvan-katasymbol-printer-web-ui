/** Just enough of the Chrome DevTools Protocol to open pages in a headless Chrome and call into them. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

type Params = Record<string, unknown>;
interface Message {
	id?: number;
	method?: string;
	sessionId?: string;
	/** Shapes differ per method; see https://chromedevtools.github.io/devtools-protocol/. */
	params?: any;
	result?: any;
	error?: { message: string };
}

const CANDIDATES = [
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Chromium.app/Contents/MacOS/Chromium',
	'/usr/bin/google-chrome',
	'/usr/bin/chromium',
	'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];

function findChrome(): string {
	const found = process.env.CHROME_PATH ?? CANDIDATES.find((p) => fs.existsSync(p));
	if (!found) throw new Error('Google Chrome not found. Set CHROME_PATH to its executable.');
	return found;
}

export class Chrome {
	private nextId = 1;
	private pending = new Map<number, { resolve(v: Message['result']): void; reject(e: Error): void }>();
	private listeners = new Set<(m: Message) => void>();
	private input: Writable;
	private exited: Promise<void>;
	/** Why Chrome is no longer running, once it isn't. */
	private gone: string | null = null;
	private dir: string;

	/** Runs with its own profile in `dir`, talking over a pipe (no debugging port to collide on). */
	constructor(dir: string) {
		this.dir = dir;
		const child = spawn(
			findChrome(),
			[
				'--headless=new',
				'--remote-debugging-pipe',
				`--user-data-dir=${path.join(dir, 'profile')}`,
				'--no-first-run',
				'--no-default-browser-check',
				'--disable-background-networking',
				'--disable-component-update',
				'--disable-extensions',
				'--use-mock-keychain',
				// Several pages are open at once; Chrome would stop drawing the ones it takes for covered.
				'--disable-backgrounding-occluded-windows',
				'--disable-renderer-backgrounding',
				'--disable-background-timer-throttling',
				// Drawn by the GPU, the same smooth preview differs by 1/255 in a few pixels from page to page.
				'--disable-accelerated-2d-canvas'
			],
			{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
		);
		this.input = child.stdio[3] as Writable;
		this.input.on('error', () => {});
		this.exited = new Promise((resolve) => {
			const gone = (why: string) => {
				this.gone = why;
				for (const p of this.pending.values()) p.reject(new Error(why));
				this.pending.clear();
				resolve();
			};
			child.on('error', (e) => gone(`Chrome didn't start: ${e.message}`));
			child.on('exit', (code) => gone(`Chrome exited (${code})`));
		});
		let buffered = Buffer.alloc(0);
		(child.stdio[4] as Readable).on('data', (chunk: Buffer) => {
			buffered = Buffer.concat([buffered, chunk]);
			for (let end; (end = buffered.indexOf(0)) >= 0; buffered = buffered.subarray(end + 1)) this.receive(JSON.parse(buffered.toString('utf8', 0, end)));
		});
	}

	private receive(m: Message) {
		if (m.id === undefined) {
			for (const listen of [...this.listeners]) listen(m);
			return;
		}
		const p = this.pending.get(m.id);
		this.pending.delete(m.id);
		if (m.error) p?.reject(new Error(m.error.message));
		else p?.resolve(m.result);
	}

	send(method: string, params: Params = {}, sessionId?: string): Promise<Message['result']> {
		// Nothing will answer once Chrome is gone: fail now, or the caller waits for ever.
		if (this.gone) return Promise.reject(new Error(this.gone));
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
		});
	}

	on(listen: (m: Message) => void) {
		this.listeners.add(listen);
		return () => this.listeners.delete(listen);
	}

	/** Resolves with the first event `match` accepts. */
	event(match: (m: Message) => boolean, what: string, ms = 30000): Promise<Message> {
		return new Promise((resolve, reject) => {
			const done = () => (off(), clearTimeout(timer));
			const timer = setTimeout(() => (done(), reject(new Error(`Timed out waiting for ${what}`))), ms);
			const off = this.on((m) => {
				if (!match(m)) return;
				done();
				resolve(m);
			});
		});
	}

	/** Open `url` as a first visit: a new browser context, with no storage or cache from other pages. */
	async open(url: string): Promise<Page> {
		const { browserContextId } = await this.send('Target.createBrowserContext');
		const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId });
		const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
		const page = new Page(this, sessionId, browserContextId, this.dir);
		await page.load(url);
		return page;
	}

	async close() {
		await Promise.race([this.send('Browser.close').catch(() => {}), this.exited]);
		await this.exited;
	}
}

export class Page {
	/** Uncaught errors and unhandled rejections since the page opened. */
	errors: string[] = [];
	private chrome: Chrome;
	private sessionId: string;
	private contextId: string;
	private dir: string;

	constructor(chrome: Chrome, sessionId: string, contextId: string, dir: string) {
		this.chrome = chrome;
		this.sessionId = sessionId;
		this.contextId = contextId;
		this.dir = dir;
		chrome.on((m) => {
			if (m.sessionId !== sessionId || m.method !== 'Runtime.exceptionThrown') return;
			const e = m.params.exceptionDetails;
			this.errors.push(e.exception?.description?.split('\n')[0] ?? e.text);
		});
	}

	async load(url: string) {
		const send = (method: string, params: Params = {}) => this.chrome.send(method, params, this.sessionId);
		await send('Runtime.enable');
		await send('Page.enable');
		await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
		const loaded = this.chrome.event((m) => m.sessionId === this.sessionId && m.method === 'Page.loadEventFired', `${url} to load`, 60000);
		await send('Page.navigate', { url });
		await loaded;
	}

	/** Evaluate an expression in the page, awaiting it if it is a promise. */
	async evaluate<T>(expression: string): Promise<T> {
		const r = await this.chrome.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, this.sessionId);
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text);
		return r.result.value as T;
	}

	/** Run `act` and return the file it makes the page download. */
	async download<T>(act: () => Promise<T>): Promise<{ result: T; fileName: string; text: string }> {
		await this.chrome.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', browserContextId: this.contextId, downloadPath: this.dir, eventsEnabled: true });
		const begun = this.chrome.event((m) => m.method === 'Browser.downloadWillBegin', 'a download');
		const finished = this.chrome.event((m) => m.method === 'Browser.downloadProgress' && m.params.state !== 'inProgress', 'the download to finish');
		const [result, { params: file }, { params: end }] = await Promise.all([act(), begun, finished]);
		if (end.state !== 'completed') throw new Error(`Download ${end.state}`);
		return { result, fileName: file.suggestedFilename, text: fs.readFileSync(path.join(this.dir, file.guid), 'utf8') };
	}

	async close() {
		await this.chrome.send('Target.disposeBrowserContext', { browserContextId: this.contextId });
	}
}
