import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CredentialsProvider } from '@tidal-music/common';
import type { MediaProduct, PlaybackState } from '@tidal-music/player';

import puppeteer, { Browser, Page } from 'puppeteer';

type PlayerHostOptions = {
	headless?: boolean;
	executablePath?: string;
	chromiumArgs?: string[];
	logBrowserConsole?: boolean;
};

const playerHtml = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<title>Tuidal Player</title>
	</head>
	<body>
		<template id="tidal-player-root"></template>
	</body>
</html>`;

const defaultChromiumArgs = [
	'--autoplay-policy=no-user-gesture-required',
	'--disable-background-timer-throttling',
	'--disable-backgrounding-occluded-windows',
	'--disable-renderer-backgrounding',
	'--disable-features=TranslateUI',
	'--no-default-browser-check',
	'--window-size=480,360',
];

const resolvePackageRoot = (): string => {
	const here = path.dirname(fileURLToPath(import.meta.url));
	return path.resolve(here, '..', '..');
};

const resolvePlayerDist = (): string =>
	path.join(
		resolvePackageRoot(),
		'node_modules',
		'@tidal-music',
		'player',
		'dist',
	);

const contentTypeFor = (filePath: string): string => {
	switch (path.extname(filePath)) {
		case '.js':
			return 'text/javascript; charset=utf-8';
		case '.map':
			return 'application/json; charset=utf-8';
		case '.html':
			return 'text/html; charset=utf-8';
		default:
			return 'application/octet-stream';
	}
};

const startPlayerServer = async (): Promise<{
	server: http.Server;
	baseUrl: string;
}> => {
	const distDir = resolvePlayerDist();
	const server = http.createServer((req, res) => {
		if (!req.url || req.method !== 'GET') {
			res.statusCode = 405;
			res.end();
			return;
		}

		const { pathname } = new URL(req.url, 'http://127.0.0.1');

		if (pathname === '/' || pathname === '/index.html') {
			res.statusCode = 200;
			res.setHeader('Content-Type', 'text/html; charset=utf-8');
			res.end(playerHtml);
			return;
		}

		if (!pathname.startsWith('/player/')) {
			res.statusCode = 404;
			res.end();
			return;
		}

		const relativePath = pathname.replace('/player/', '');
		const resolvedPath = path.resolve(distDir, relativePath);

		if (!resolvedPath.startsWith(distDir)) {
			res.statusCode = 403;
			res.end();
			return;
		}

		if (!fs.existsSync(resolvedPath)) {
			res.statusCode = 404;
			res.end();
			return;
		}

		res.statusCode = 200;
		res.setHeader('Content-Type', contentTypeFor(resolvedPath));
		fs.createReadStream(resolvedPath).pipe(res);
	});

	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', () => resolve());
	});

	const address = server.address();
	if (!address || typeof address === 'string') {
		throw new Error('Player server failed to bind to a port');
	}

	return { server, baseUrl: `http://127.0.0.1:${address.port}` };
};

export class TidalPlayerHost extends EventEmitter {
	private browser?: Browser;
	private page?: Page;
	private server?: http.Server;
	private playbackState: PlaybackState = 'IDLE';

	constructor(
		private readonly credentialsProvider: CredentialsProvider,
		private readonly options: PlayerHostOptions = {},
	) {
		super();
	}

	static async create(
		credentialsProvider: CredentialsProvider,
		options?: PlayerHostOptions,
	): Promise<TidalPlayerHost> {
		const host = new TidalPlayerHost(credentialsProvider, options);
		await host.init();
		return host;
	}

	getPlaybackState(): PlaybackState {
		return this.playbackState;
	}

	async load(
		mediaProduct: MediaProduct,
		assetPosition = 0,
		prefetch = false,
	): Promise<void> {
		const page = this.ensurePage();
		await page.evaluate(
			({ mediaProduct, assetPosition, prefetch }) => {
				const scope = globalThis as unknown as {
					tuidalApi: {
						load: (
							product: MediaProduct,
							position?: number,
							prefetch?: boolean,
						) => Promise<void>;
					};
				};
				return scope.tuidalApi.load(mediaProduct, assetPosition, prefetch);
			},
			{ mediaProduct, assetPosition, prefetch },
		);
	}

	async play(): Promise<void> {
		const page = this.ensurePage();
		await page.evaluate(() => {
			const scope = globalThis as unknown as {
				tuidalApi: { play: () => Promise<void> };
			};
			return scope.tuidalApi.play();
		});
	}

	async pause(): Promise<void> {
		const page = this.ensurePage();
		await page.evaluate(() => {
			const scope = globalThis as unknown as {
				tuidalApi: { pause: () => void };
			};
			scope.tuidalApi.pause();
		});
	}

	async seek(seconds: number): Promise<void> {
		const page = this.ensurePage();
		await page.evaluate((position) => {
			const scope = globalThis as unknown as {
				tuidalApi: { seek: (value: number) => Promise<unknown> };
			};
			return scope.tuidalApi.seek(position);
		}, seconds);
	}

	async getMediaProduct(): Promise<MediaProduct | null> {
		const page = this.ensurePage();
		return page.evaluate(() => {
			const scope = globalThis as unknown as {
				tuidalApi: { getMediaProduct: () => MediaProduct | null };
			};
			return scope.tuidalApi.getMediaProduct();
		});
	}

	async setNext(
		mediaProduct?: MediaProduct,
		sessionTags: string[] = [],
	): Promise<void> {
		const page = this.ensurePage();
		await page.evaluate(
			({ mediaProduct, sessionTags }) => {
				const scope = globalThis as unknown as {
					tuidalApi: {
						setNext: (product?: MediaProduct, tags?: string[]) => Promise<void>;
					};
				};
				return scope.tuidalApi.setNext(mediaProduct, sessionTags);
			},
			{ mediaProduct, sessionTags },
		);
	}

	async close(): Promise<void> {
		if (this.page) {
			await this.page.close();
			this.page = undefined;
		}

		if (this.browser) {
			await this.browser.close();
			this.browser = undefined;
		}

		if (this.server) {
			await new Promise<void>((resolve) => {
				this.server?.close(() => resolve());
			});
			this.server = undefined;
		}
	}

	private ensurePage(): Page {
		if (!this.page) {
			throw new Error('Player host is not initialized');
		}
		return this.page;
	}

	private async init(): Promise<void> {
		const { server, baseUrl } = await startPlayerServer();
		this.server = server;

		const headless =
			this.options.headless ??
			(process.env.TUIDAL_HEADLESS
				? process.env.TUIDAL_HEADLESS !== 'false'
				: true);
		const executablePath =
			this.options.executablePath ?? process.env.PUPPETEER_EXECUTABLE_PATH;

		const browser = await puppeteer.launch({
			headless,
			executablePath,
			args: [...defaultChromiumArgs, ...(this.options.chromiumArgs ?? [])],
		});

		const page = await browser.newPage();

		if (this.options.logBrowserConsole) {
			page.on('console', (message) => {
				console.log(`[player] ${message.text()}`);
			});
			page.on('pageerror', (error) => {
				console.error('[player] page error', error);
			});
		}

		await page.evaluateOnNewDocument(() => {
			const scope = globalThis as unknown as {
				__name?: (target: unknown, name?: string) => unknown;
			};
			if (typeof scope.__name !== 'function') {
				scope.__name = (target) => target;
			}
		});

		await page.exposeFunction('tuidalGetCredentials', async () => {
			const credentials = await this.credentialsProvider.getCredentials();
			return credentials ? JSON.parse(JSON.stringify(credentials)) : null;
		});

		await page.exposeFunction('tuidalSendEvent', async (event: unknown) => {
			this.emit('event', event);
		});

		await page.exposeFunction('tuidalEmit', (type: string, detail: unknown) => {
			if (
				type === 'playback-state-change' &&
				typeof detail === 'object' &&
				detail &&
				'state' in detail
			) {
				const state = (detail as { state?: PlaybackState }).state;
				if (state) {
					this.playbackState = state;
				}
			}

			if (type === 'error' && this.listenerCount('error') === 0) {
				console.error('[player] error', detail);
				return;
			}

			this.emit(type, detail);
		});

		await page.goto(`${baseUrl}/index.html`, {
			waitUntil: 'domcontentloaded',
		});

		await page.evaluate(() => {
			const scope = globalThis as unknown as {
				tuidalGetCredentials: () => Promise<unknown>;
				tuidalSendEvent: (event: unknown) => void;
				tuidalEmit: (type: string, detail: unknown) => void;
				tuidalApi: {
					load: (
						product: MediaProduct,
						position?: number,
						prefetch?: boolean,
					) => Promise<void>;
					play: () => Promise<void>;
					pause: () => void;
					seek: (value: number) => Promise<unknown>;
					setNext: (product?: MediaProduct, tags?: string[]) => Promise<void>;
					getPlaybackState: () => PlaybackState;
					getMediaProduct: () => MediaProduct | null;
				};
			};

			return import('/player/index.js').then((player) => {
				player.bootstrap({
					outputDevices: false,
					players: [
						{
							itemTypes: ['track', 'video'],
							player: 'browser',
							qualities: ['LOW', 'HIGH', 'LOSSLESS', 'HI_RES_LOSSLESS'],
						},
					],
				});

				player.setCredentialsProvider({
					getCredentials: () => scope.tuidalGetCredentials(),
					bus: () => {},
				});

				player.setEventSender({
					sendEvent: (event: unknown) => scope.tuidalSendEvent(event),
				});

				const forward = (type: string) => {
					player.events.addEventListener(
						type,
						(event: { detail?: unknown }) => {
							scope.tuidalEmit(type, event.detail ?? null);
						},
					);
				};

				[
					'playback-state-change',
					'media-product-transition',
					'ended',
					'error',
				].forEach(forward);

				scope.tuidalApi = {
					load: (product, position, prefetch) =>
						player.load(product, position, prefetch),
					play: () => player.play(),
					pause: () => player.pause(),
					seek: (value) => player.seek(value),
					setNext: (product, tags) => player.setNext(product, tags),
					getPlaybackState: () => player.getPlaybackState(),
					getMediaProduct: () => player.getMediaProduct(),
				};
			});
		});

		this.browser = browser;
		this.page = page;
	}
}

export const createTidalPlayerHost = (
	credentialsProvider: CredentialsProvider,
	options?: PlayerHostOptions,
): Promise<TidalPlayerHost> =>
	TidalPlayerHost.create(credentialsProvider, options);
