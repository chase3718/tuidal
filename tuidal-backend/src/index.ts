import 'dotenv/config';
import './util/local-storage.js';
import './util/web-events.js';
import http from 'node:http';
import type { Socket } from 'node:net';
import Events from './util/events.js';
import {
	beginUserLogin,
	completeUserLogin,
	initAuth,
} from './tidal/auth.js';
import {
	createTidalApiClient,
	getTrack,
	searchByType,
	searchTopHits,
} from './tidal/api.js';
import { createMpvPlayerHost } from './tidal/mpv-player-host.js';
import { createTidalPlayerHost } from './tidal/player-host.js';
import { PlaybackQueue } from './tidal/queue.js';
import type {
	MediaProduct,
	PlaybackContext,
	PlaybackState,
} from '@tidal-music/player';

type UserCredentials = {
	token?: string;
	userId?: string;
};

type PlayerHost =
	| Awaited<ReturnType<typeof createTidalPlayerHost>>
	| Awaited<ReturnType<typeof createMpvPlayerHost>>;

type CommandPayload = {
	name: string;
	args: string[];
	raw: string;
};

const toPlaybackStatus = (
	state: PlaybackState,
): 'Playing' | 'Paused' | 'Stopped' => {
	switch (state) {
		case 'PLAYING':
			return 'Playing';
		case 'NOT_PLAYING':
		case 'STALLED':
			return 'Paused';
		case 'IDLE':
		default:
			return 'Stopped';
	}
};

const hasUserCredentials = (
	credentials: UserCredentials | null | undefined,
): boolean => Boolean(credentials?.token && credentials?.userId);

const isCommandPayload = (value: unknown): value is CommandPayload =>
	Boolean(
		value &&
			typeof value === 'object' &&
			'raw' in value &&
			'name' in value &&
			'args' in value,
	);

const isSocket = (value: unknown): value is Socket =>
	Boolean(value && typeof (value as Socket).write === 'function');

type AuthState = {
	inFlight: Promise<void> | null;
	loginUrl: string | null;
	redirectUri: string | null;
	server: http.Server | null;
	resolve?: () => void;
	reject?: (error: unknown) => void;
};

const createAuthState = (): AuthState => ({
	inFlight: null,
	loginUrl: null,
	redirectUri: null,
	server: null,
});

const waitForUserAuth = async (
	authProvider: { getCredentials: () => Promise<UserCredentials> },
): Promise<void> => {
	let credentials: UserCredentials | null = null;

	try {
		credentials = await authProvider.getCredentials();
	} catch {
		credentials = null;
	}

	if (hasUserCredentials(credentials)) {
		return;
	}

	console.log('Waiting for login from the TUI...');

	while (!hasUserCredentials(credentials)) {
		await new Promise((resolve) => setTimeout(resolve, 2000));

		try {
			credentials = await authProvider.getCredentials();
		} catch {
			credentials = null;
		}
	}
};

const writeAuthMessage = (connection: Socket, payload: unknown) => {
	connection.write(`${JSON.stringify(payload)}\n`);
};

const writeResponse = (
	connection: Socket,
	command: string,
	status: 'ok' | 'error',
	data?: unknown,
) => {
	connection.write(
		`${JSON.stringify({ type: 'response', command, status, data })}\n`,
	);
};

const writeEvent = (connection: Socket, event: string, data?: unknown) => {
	connection.write(
		`${JSON.stringify({ type: 'event', event, data })}\n`,
	);
};

const getPayloadText = (payload: CommandPayload): string =>
	payload.raw.slice(payload.name.length).trim();

const parseJsonPayload = <T>(payload: CommandPayload): T => {
	const raw = getPayloadText(payload);
	if (!raw) {
		throw new Error('Missing JSON payload.');
	}
	return JSON.parse(raw) as T;
};

const resolvePlayerBackend = (): 'browser' | 'mpv' => {
	const raw = process.env.TUIDAL_PLAYER?.toLowerCase();
	if (raw === 'mpv') {
		return 'mpv';
	}
	return 'browser';
};

const shouldLogEvents = process.env.TUIDAL_LOG_EVENTS !== 'false';

const logPlayerEvent = (event: string, detail: unknown): void => {
	if (!shouldLogEvents) {
		return;
	}
	console.log(`[player] ${event}`, detail);
};

const resolveCountryCode = (): string =>
	process.env.TUIDAL_COUNTRY_CODE ??
	process.env.TIDAL_COUNTRY_OVERRIDE ??
	'NO';

type MediaProductPayload = {
	productId: string;
	productType?: MediaProduct['productType'];
	sourceId?: string;
	sourceType?: string;
	referenceId?: string;
	extras?: Record<string, unknown>;
};

type SearchFilter =
	| 'topHits'
	| 'tracks'
	| 'albums'
	| 'artists'
	| 'playlists'
	| 'videos';

type QueueSetPayload =
	| MediaProductPayload[]
	| {
			items: MediaProductPayload[];
			startIndex?: number;
			shuffle?: boolean;
			autoPlay?: boolean;
	  };

type QueueAddPayload = MediaProductPayload[] | { items: MediaProductPayload[] };

const buildMediaProduct = (payload: MediaProductPayload): MediaProduct => {
	if (!payload.productId) {
		throw new Error('productId is required.');
	}

	return {
		productId: payload.productId,
		productType: payload.productType ?? 'track',
		sourceId: payload.sourceId ?? 'tui',
		sourceType: payload.sourceType ?? 'TUI',
		referenceId: payload.referenceId,
		extras: payload.extras,
	};
};

const normalizeSearchType = (value?: string): SearchFilter | undefined => {
	if (!value) {
		return undefined;
	}
	const normalized = value.toLowerCase();
	switch (normalized) {
		case 'top':
		case 'tophits':
		case 'top_hits':
		case 'top-hits':
			return 'topHits';
		case 'song':
		case 'songs':
		case 'track':
		case 'tracks':
			return 'tracks';
		case 'album':
		case 'albums':
			return 'albums';
		case 'artist':
		case 'artists':
			return 'artists';
		case 'playlist':
		case 'playlists':
			return 'playlists';
		case 'video':
		case 'videos':
			return 'videos';
		default:
			return undefined;
	}
};

const parseSearchPayload = (payload: CommandPayload): {
	query: string;
	type?: SearchFilter;
	invalidType?: string;
} => {
	const raw = getPayloadText(payload);
	const tokens = raw.split(/\s+/).filter(Boolean);
	let typeRaw: string | undefined;
	const queryTokens: string[] = [];

	for (let i = 0; i < tokens.length; i += 1) {
		const token = tokens[i];
		if (token === '--type' || token === '-t') {
			typeRaw = tokens[i + 1];
			i += 1;
			continue;
		}
		if (token.startsWith('--type=')) {
			typeRaw = token.slice('--type='.length);
			continue;
		}
		queryTokens.push(token);
	}

	const type = normalizeSearchType(typeRaw);
	return {
		query: queryTokens.join(' ').trim(),
		type,
		invalidType: typeRaw && !type ? typeRaw : undefined,
	};
};

const isSameMediaProduct = (
	left: MediaProduct,
	right: MediaProduct,
): boolean =>
	left.productId === right.productId && left.productType === right.productType;

const resolveRedirectUri = (): URL => {
	const raw = process.env.TUIDAL_REDIRECT_URI;
	if (!raw) {
		throw new Error(
			'TUIDAL_REDIRECT_URI is not set. Configure a loopback redirect URI and retry.',
		);
	}
	const redirectUri = new URL(raw);
	if (redirectUri.protocol !== 'http:') {
		throw new Error(
			`Unsupported redirect URI protocol: ${redirectUri.protocol}. Use http://127.0.0.1:<port>/callback.`,
		);
	}
	if (!['127.0.0.1', 'localhost'].includes(redirectUri.hostname)) {
		throw new Error(
			'Redirect URI must use a loopback host (127.0.0.1 or localhost) so the backend can receive the callback.',
		);
	}
	if (!redirectUri.port) {
		throw new Error(
			'Redirect URI must include an explicit port (for example http://127.0.0.1:47832/callback).',
		);
	}
	return redirectUri;
};

async function main() {
	const authProvider = await initAuth();
	const apiClient = createTidalApiClient(authProvider);
	const authState = createAuthState();
	const eventSubscribers = new Set<Socket>();
	const queue = new PlaybackQueue();
	let queueSynced = false;
	let player: PlayerHost | null = null;
	let nowPlaying: { mediaProduct: MediaProduct; playbackContext: PlaybackContext } | null =
		null;
	let lastRequestedMediaProduct: MediaProduct | null = null;
	let lastPlayerError: { detail: unknown; at: number } | null = null;

	const startAuthFlow = async (): Promise<{
		loginUrl: string;
		redirectUri: string;
	}> => {
		if (!authState.inFlight) {
			const redirectUri = resolveRedirectUri();
			const loginUrl = await beginUserLogin(redirectUri.toString());

			authState.loginUrl = loginUrl;
			authState.redirectUri = redirectUri.toString();

			authState.inFlight = new Promise<void>((resolve, reject) => {
				authState.resolve = resolve;
				authState.reject = reject;

				const server = http.createServer((req, res) => {
					if (!req.url || req.method !== 'GET') {
						res.statusCode = 405;
						res.end();
						return;
					}

					const requestUrl = new URL(req.url, authState.redirectUri!);
					if (requestUrl.pathname !== redirectUri.pathname) {
						res.statusCode = 404;
						res.end('Not found');
						return;
					}

					if (!requestUrl.search) {
						res.statusCode = 400;
						res.end('Missing authorization response.');
						return;
					}

					completeUserLogin(requestUrl.search)
						.then(() => {
							res.statusCode = 200;
							res.end('Login completed. You can return to the app.');
							resolve();
						})
						.catch((error) => {
							res.statusCode = 500;
							res.end('Login failed. Check the backend logs.');
							reject(error);
						})
						.finally(() => {
							server.close();
						});
				});

				server.on('error', reject);
				server.listen(
					Number(redirectUri.port),
					redirectUri.hostname,
					() => {
						authState.server = server;
					},
				);
			}).finally(() => {
				authState.inFlight = null;
				authState.loginUrl = null;
				authState.redirectUri = null;
				authState.server = null;
				authState.resolve = undefined;
				authState.reject = undefined;
			});
		}

		if (!authState.loginUrl || !authState.redirectUri) {
			throw new Error('Login flow did not initialize');
		}

		return {
			loginUrl: authState.loginUrl,
			redirectUri: authState.redirectUri,
		};
	};

	const handleAuthRequest = async (connection: Socket) => {
		let credentials: UserCredentials | null = null;

		try {
			credentials = await authProvider.getCredentials();
		} catch {
			credentials = null;
		}

		if (hasUserCredentials(credentials)) {
			writeAuthMessage(connection, {
				type: 'auth',
				status: 'success',
			});
			return;
		}

		try {
			const { loginUrl, redirectUri } = await startAuthFlow();
			writeAuthMessage(connection, {
				type: 'auth',
				status: 'login',
				loginUrl,
				redirectUri,
			});

			await authState.inFlight;

			writeAuthMessage(connection, {
				type: 'auth',
				status: 'success',
			});
		} catch (error) {
			writeAuthMessage(connection, {
				type: 'auth',
				status: 'error',
				message: error instanceof Error ? error.message : String(error),
			});
		}
	};

	const requireUserAuth = async (
		command: string,
		connection: Socket,
	): Promise<boolean> => {
		let credentials: UserCredentials | null = null;

		try {
			credentials = await authProvider.getCredentials();
		} catch {
			credentials = null;
		}

		if (!hasUserCredentials(credentials)) {
			writeResponse(connection, command, 'error', {
				message: 'auth_required',
			});
			return false;
		}

		return true;
	};

	const requirePlayer = (command: string, connection: Socket): boolean => {
		if (!player) {
			writeResponse(connection, command, 'error', {
				message: 'player_not_ready',
			});
			return false;
		}
		return true;
	};

	const broadcast = (event: string, data?: unknown) => {
		eventSubscribers.forEach((socket) => {
			try {
				writeEvent(socket, event, data);
			} catch {
				eventSubscribers.delete(socket);
			}
		});
	};

	const recordPlayerError = (detail: unknown) => {
		lastPlayerError = { detail, at: Date.now() };
	};

	const getRecentPlayerError = (maxAgeMs = 15000) => {
		if (!lastPlayerError) {
			return null;
		}
		if (Date.now() - lastPlayerError.at > maxAgeMs) {
			return null;
		}
		return lastPlayerError.detail;
	};

	const formatPlayerError = (error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes('No active player')) {
			const detail = getRecentPlayerError();
			return detail
				? { message: 'no_active_player', error: detail }
				: { message: 'no_active_player' };
		}
		return { message };
	};

	const getQueueSnapshot = () => queue.getSnapshot();

	const broadcastQueue = () => {
		broadcast('queue-update', getQueueSnapshot());
	};

	const setNextFromQueue = async () => {
		if (!player || !queueSynced) {
			return;
		}
		const next = queue.getNext();
		await player.setNext(next ?? undefined);
	};

	const clearQueue = async () => {
		queueSynced = false;
		const snapshot = queue.clear();
		if (player) {
			await player.setNext(undefined);
		}
		broadcastQueue();
		return snapshot;
	};

	const isSocketCommand = (
		payload: unknown,
		connection: unknown,
	): connection is Socket =>
		isCommandPayload(payload) && isSocket(connection);

	const knownCommands = new Set([
		'auth',
		'ping',
		'events',
		'status',
		'state',
		'now_playing',
		'search',
		'track',
		'queue',
		'queue_set',
		'queue_add',
		'queue_clear',
		'load',
		'set_next',
		'next',
		'previous',
		'shuffle',
		'seek',
		'play',
		'pause',
		'stop',
		'playpause',
	]);

	Events.subscribe('socket:connect', (connection) => {
		if (isSocket(connection)) {
			eventSubscribers.delete(connection);
		}
	});

	Events.subscribe('socket:end', (connection) => {
		if (isSocket(connection)) {
			eventSubscribers.delete(connection);
		}
	});

	Events.subscribe('socket:error', (_error, connection) => {
		if (isSocket(connection)) {
			eventSubscribers.delete(connection);
		}
	});

	Events.subscribe('command', (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!knownCommands.has(payload.name)) {
			writeResponse(connection, payload.name, 'error', {
				message: 'unknown_command',
			});
		}
	});

	Events.subscribe('auth', (payload, connection) => {
		if (!isSocket(connection)) {
			return;
		}

		handleAuthRequest(connection).catch((error) => {
			const message = error instanceof Error ? error.message : String(error);
			console.error('Auth request failed:', message);
			writeResponse(connection, 'auth', 'error', { message });
		});
	});

	Events.subscribe('ping', (_payload, connection) => {
		if (!isSocket(connection)) {
			return;
		}

		writeResponse(connection, 'ping', 'ok', { ts: Date.now() });
	});

	Events.subscribe('events', (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		const action = payload.args[0]?.toLowerCase() ?? 'on';
		if (action === 'on') {
			eventSubscribers.add(connection);
			writeResponse(connection, 'events', 'ok', { subscribed: true });
			return;
		}
		if (action === 'off') {
			eventSubscribers.delete(connection);
			writeResponse(connection, 'events', 'ok', { subscribed: false });
			return;
		}

		writeResponse(connection, 'events', 'error', {
			message: 'expected "on" or "off"',
		});
	});

	Events.subscribe('status', (_payload, connection) => {
		if (!isSocket(connection)) {
			return;
		}

		writeResponse(connection, 'status', 'ok', {
			playbackState: player ? player.getPlaybackState() : 'IDLE',
			nowPlaying,
			queue: getQueueSnapshot(),
			queueSynced,
		});
	});

	Events.subscribe('state', (_payload, connection) => {
		if (!isSocket(connection)) {
			return;
		}

		writeResponse(connection, 'state', 'ok', {
			playbackState: player ? player.getPlaybackState() : 'IDLE',
		});
	});

	Events.subscribe('now_playing', (_payload, connection) => {
		if (!isSocket(connection)) {
			return;
		}

		writeResponse(connection, 'now_playing', 'ok', { nowPlaying });
	});

	Events.subscribe('search', async (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('search', connection))) {
			return;
		}

		const { query, type, invalidType } = parseSearchPayload(payload);
		if (!query) {
			writeResponse(connection, 'search', 'error', {
				message: 'query_required',
			});
			return;
		}
		if (invalidType) {
			writeResponse(connection, 'search', 'error', {
				message: 'invalid_search_type',
				type: invalidType,
				allowed: ['topHits', 'tracks', 'albums', 'artists', 'playlists', 'videos'],
			});
			return;
		}

		const countryCode = resolveCountryCode();
		const searchType = type ?? 'topHits';
		const { hits, error } =
			searchType === 'topHits'
				? await searchTopHits(apiClient, query, countryCode)
				: await searchByType(apiClient, query, searchType, countryCode);
		if (error) {
			writeResponse(connection, 'search', 'error', {
				message: 'search_failed',
				error,
			});
			return;
		}

		writeResponse(connection, 'search', 'ok', { hits, type: searchType });
	});

	Events.subscribe('track', async (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('track', connection))) {
			return;
		}

		const id = payload.args[0];
		if (!id) {
			writeResponse(connection, 'track', 'error', {
				message: 'track_id_required',
			});
			return;
		}

		const countryCode = payload.args[1] ?? resolveCountryCode();
		const { track, error } = await getTrack(apiClient, id, countryCode);
		if (error) {
			writeResponse(connection, 'track', 'error', {
				message: 'track_fetch_failed',
				error,
			});
			return;
		}

		writeResponse(connection, 'track', 'ok', { track });
	});

	Events.subscribe('queue', (_payload, connection) => {
		if (!isSocket(connection)) {
			return;
		}

		writeResponse(connection, 'queue', 'ok', {
			queue: getQueueSnapshot(),
			queueSynced,
		});
	});

	Events.subscribe('queue_set', async (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('queue_set', connection))) {
			return;
		}
		if (!requirePlayer('queue_set', connection)) {
			return;
		}

		try {
			const raw = parseJsonPayload<QueueSetPayload>(payload);
			const items = Array.isArray(raw) ? raw : raw.items ?? [];
			if (!Array.isArray(items) || items.length === 0) {
				writeResponse(connection, 'queue_set', 'error', {
					message: 'queue_items_required',
				});
				return;
			}

			const mediaProducts = items.map(buildMediaProduct);
			const snapshot = queue.setQueue(mediaProducts, {
				startIndex:
					!Array.isArray(raw) && typeof raw.startIndex === 'number'
						? raw.startIndex
						: undefined,
				shuffle:
					!Array.isArray(raw) && typeof raw.shuffle === 'boolean'
						? raw.shuffle
						: undefined,
			});

			queueSynced = Boolean(snapshot.current);

			if (snapshot.current) {
				lastRequestedMediaProduct = snapshot.current;
				await player.load(snapshot.current);
				await player.setNext(snapshot.next ?? undefined);
				if (!Array.isArray(raw) && raw.autoPlay) {
					await player.play();
				}
			}

			writeResponse(connection, 'queue_set', 'ok', { queue: snapshot });
			broadcastQueue();
		} catch (error) {
			queueSynced = false;
			writeResponse(connection, 'queue_set', 'error', {
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});

	Events.subscribe('queue_add', async (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('queue_add', connection))) {
			return;
		}
		if (!requirePlayer('queue_add', connection)) {
			return;
		}

		try {
			const raw = parseJsonPayload<QueueAddPayload>(payload);
			const items = Array.isArray(raw) ? raw : raw.items ?? [];
			if (!Array.isArray(items) || items.length === 0) {
				writeResponse(connection, 'queue_add', 'error', {
					message: 'queue_items_required',
				});
				return;
			}

			const hadItems = queue.hasItems();
			const mediaProducts = items.map(buildMediaProduct);
			const snapshot = queue.append(mediaProducts);
			if (!hadItems) {
				queueSynced = false;
			}
			if (queueSynced) {
				await setNextFromQueue();
			}

			writeResponse(connection, 'queue_add', 'ok', { queue: snapshot });
			broadcastQueue();
		} catch (error) {
			writeResponse(connection, 'queue_add', 'error', {
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});

	Events.subscribe('queue_clear', async (_payload, connection) => {
		if (!isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('queue_clear', connection))) {
			return;
		}

		const snapshot = await clearQueue();
		writeResponse(connection, 'queue_clear', 'ok', { queue: snapshot });
	});

	Events.subscribe('next', async (payload, connection) => {
		const fromSocket = isSocketCommand(payload, connection);
		if (fromSocket) {
			if (!(await requireUserAuth('next', connection))) {
				return;
			}
			if (!requirePlayer('next', connection)) {
				return;
			}
		} else if (!player) {
			return;
		}

		if (!queueSynced || !queue.hasItems()) {
			if (fromSocket) {
				writeResponse(connection, 'next', 'error', {
					message: 'queue_not_ready',
				});
			}
			return;
		}

		const nextItem = queue.advance();
		if (!nextItem) {
			if (fromSocket) {
				writeResponse(connection, 'next', 'error', {
					message: 'queue_end',
				});
			}
			return;
		}

		try {
			lastRequestedMediaProduct = nextItem;
			await player.load(nextItem);
			await player.play();
			await setNextFromQueue();
			broadcastQueue();

			if (fromSocket) {
				writeResponse(connection, 'next', 'ok', { mediaProduct: nextItem });
			}
		} catch (error) {
			if (fromSocket) {
				writeResponse(connection, 'next', 'error', {
					message: error instanceof Error ? error.message : String(error),
				});
			} else {
				console.error('Failed to advance queue:', error);
			}
		}
	});

	Events.subscribe('previous', async (payload, connection) => {
		const fromSocket = isSocketCommand(payload, connection);
		if (fromSocket) {
			if (!(await requireUserAuth('previous', connection))) {
				return;
			}
			if (!requirePlayer('previous', connection)) {
				return;
			}
		} else if (!player) {
			return;
		}

		if (!queueSynced || !queue.hasItems()) {
			if (fromSocket) {
				writeResponse(connection, 'previous', 'error', {
					message: 'queue_not_ready',
				});
			}
			return;
		}

		const previousItem = queue.rewind();
		if (!previousItem) {
			if (fromSocket) {
				writeResponse(connection, 'previous', 'error', {
					message: 'queue_start',
				});
			}
			return;
		}

		try {
			lastRequestedMediaProduct = previousItem;
			await player.load(previousItem);
			await player.play();
			await setNextFromQueue();
			broadcastQueue();

			if (fromSocket) {
				writeResponse(connection, 'previous', 'ok', {
					mediaProduct: previousItem,
				});
			}
		} catch (error) {
			if (fromSocket) {
				writeResponse(connection, 'previous', 'error', {
					message: error instanceof Error ? error.message : String(error),
				});
			} else {
				console.error('Failed to rewind queue:', error);
			}
		}
	});

	Events.subscribe('shuffle', async (payload, connection) => {
		const fromSocket = isSocketCommand(payload, connection);
		if (fromSocket) {
			if (!(await requireUserAuth('shuffle', connection))) {
				return;
			}
		}

		if (!queue.hasItems()) {
			if (fromSocket) {
				writeResponse(connection, 'shuffle', 'error', {
					message: 'queue_empty',
				});
			}
			return;
		}

		let action: 'on' | 'off' | 'toggle' = 'toggle';
		if (typeof payload === 'boolean') {
			action = payload ? 'on' : 'off';
		} else if (isCommandPayload(payload)) {
			const raw = payload.args[0]?.toLowerCase();
			if (raw === 'on' || raw === 'off' || raw === 'toggle') {
				action = raw;
			}
		}

		const snapshot =
			action === 'on'
				? queue.setShuffle(true)
				: action === 'off'
					? queue.setShuffle(false)
					: queue.toggleShuffle();

		if (queueSynced) {
			try {
				await setNextFromQueue();
			} catch (error) {
				console.error('Failed to update queue shuffle:', error);
			}
		}

		if (fromSocket) {
			writeResponse(connection, 'shuffle', 'ok', { queue: snapshot });
		}
		broadcastQueue();
	});

	Events.subscribe('load', async (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('load', connection))) {
			return;
		}
		if (!requirePlayer('load', connection)) {
			return;
		}

		try {
			const raw = parseJsonPayload<MediaProductPayload & {
				assetPosition?: number;
				prefetch?: boolean;
			}>(payload);
			const mediaProduct = buildMediaProduct(raw);
			if (queue.hasItems()) {
				await clearQueue();
			}
			lastRequestedMediaProduct = mediaProduct;
			await player.load(
				mediaProduct,
				raw.assetPosition ?? 0,
				raw.prefetch ?? false,
			);
			const active = await player.getMediaProduct();
			if (!active || !isSameMediaProduct(active, mediaProduct)) {
				writeResponse(connection, 'load', 'error', {
					message: 'load_failed',
					error: getRecentPlayerError(),
				});
				return;
			}
			writeResponse(connection, 'load', 'ok', { mediaProduct: active });
		} catch (error) {
			writeResponse(connection, 'load', 'error', {
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});

	Events.subscribe('set_next', async (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('set_next', connection))) {
			return;
		}
		if (!requirePlayer('set_next', connection)) {
			return;
		}

		try {
			const raw = parseJsonPayload<MediaProductPayload | null>(payload);
			if (queue.hasItems()) {
				await clearQueue();
			}
			if (!raw) {
				await player.setNext(undefined);
				writeResponse(connection, 'set_next', 'ok', { mediaProduct: null });
				return;
			}

			const mediaProduct = buildMediaProduct(raw);
			await player.setNext(mediaProduct);
			writeResponse(connection, 'set_next', 'ok', { mediaProduct });
		} catch (error) {
			writeResponse(connection, 'set_next', 'error', {
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});

	Events.subscribe('seek', async (payload, connection) => {
		if (!isCommandPayload(payload) || !isSocket(connection)) {
			return;
		}

		if (!(await requireUserAuth('seek', connection))) {
			return;
		}
		if (!requirePlayer('seek', connection)) {
			return;
		}

		const raw = getPayloadText(payload);
		const seconds = Number.parseFloat(raw);
		if (!Number.isFinite(seconds)) {
			writeResponse(connection, 'seek', 'error', {
				message: 'seek_requires_seconds',
			});
			return;
		}

		await player.seek(seconds);
		writeResponse(connection, 'seek', 'ok', { position: seconds });
	});

	await waitForUserAuth(authProvider);

	const playerBackend = resolvePlayerBackend();
	console.log(`Playback backend: ${playerBackend}`);
	if (playerBackend === 'mpv') {
		player = await createMpvPlayerHost(authProvider, {
			mpvPath: process.env.TUIDAL_MPV_PATH,
		});
	} else {
		player = await createTidalPlayerHost(authProvider);
	}

	player.on('playback-state-change', (detail) => {
		logPlayerEvent('playback-state-change', detail);
		if (detail && typeof detail === 'object' && 'state' in detail) {
			const state = (detail as { state?: PlaybackState }).state;
			if (state) {
				Events.setPlaybackStatus(toPlaybackStatus(state));
				broadcast('playback-state-change', { state });
			}
		}
	});

	player.on('media-product-transition', (detail) => {
		logPlayerEvent('media-product-transition', detail);
		if (
			detail &&
			typeof detail === 'object' &&
			'mediaProduct' in detail &&
			'playbackContext' in detail
		) {
			nowPlaying = detail as {
				mediaProduct: MediaProduct;
				playbackContext: PlaybackContext;
			};
			lastRequestedMediaProduct = nowPlaying.mediaProduct;
			if (queue.hasItems()) {
				const matched = queue.syncToMediaProduct(nowPlaying.mediaProduct);
				queueSynced = matched;
				if (matched) {
					setNextFromQueue().catch(console.error);
					broadcastQueue();
				}
			}
			broadcast('media-product-transition', nowPlaying);
		}
	});

	player.on('ended', (detail) => {
		logPlayerEvent('ended', detail);
		broadcast('ended', detail);
	});

	player.on('error', (detail) => {
		logPlayerEvent('error', detail);
		recordPlayerError(detail);
		broadcast('error', detail);
	});

	const startPlayback = async (): Promise<'started' | 'no_media'> => {
		if (!player) {
			return 'no_media';
		}

		try {
			await player.play();
			return 'started';
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (!message.includes('No active player')) {
				throw error;
			}
		}

		const queued = queue.getCurrent();
		if (queued) {
			queueSynced = true;
			lastRequestedMediaProduct = queued;
			await player.load(queued);
			await player.play();
			await setNextFromQueue();
			broadcastQueue();
			return 'started';
		}

		if (lastRequestedMediaProduct) {
			await player.load(lastRequestedMediaProduct);
			await player.play();
			return 'started';
		}

		if (nowPlaying?.mediaProduct) {
			await player.load(nowPlaying.mediaProduct);
			await player.play();
			return 'started';
		}

		return 'no_media';
	};

	const run = (promise: Promise<unknown>) => {
		promise.catch(console.error);
	};

	Events.subscribe('play', async (_payload, connection) => {
		if (!player) {
			if (isSocket(connection)) {
				writeResponse(connection, 'play', 'error', {
					message: 'player_not_ready',
				});
			}
			return;
		}

		try {
			const result = await startPlayback();
			if (isSocket(connection)) {
				if (result === 'started') {
					writeResponse(connection, 'play', 'ok');
				} else {
					writeResponse(connection, 'play', 'error', {
						message: 'nothing_loaded',
					});
				}
			}
		} catch (error) {
			if (isSocket(connection)) {
				writeResponse(connection, 'play', 'error', formatPlayerError(error));
			} else {
				console.error('Play failed:', error);
			}
		}
	});
	Events.subscribe('pause', (_payload, connection) => {
		if (!player) {
			if (isSocket(connection)) {
				writeResponse(connection, 'pause', 'error', {
					message: 'player_not_ready',
				});
			}
			return;
		}

		run(player.pause());
		if (isSocket(connection)) {
			writeResponse(connection, 'pause', 'ok');
		}
	});
	Events.subscribe('stop', (_payload, connection) => {
		if (!player) {
			if (isSocket(connection)) {
				writeResponse(connection, 'stop', 'error', {
					message: 'player_not_ready',
				});
			}
			return;
		}

		run(player.pause());
		if (isSocket(connection)) {
			writeResponse(connection, 'stop', 'ok');
		}
	});
	Events.subscribe('playpause', async (_payload, connection) => {
		if (!player) {
			if (isSocket(connection)) {
				writeResponse(connection, 'playpause', 'error', {
					message: 'player_not_ready',
				});
			}
			return;
		}

		if (player.getPlaybackState() === 'PLAYING') {
			run(player.pause());
			if (isSocket(connection)) {
				writeResponse(connection, 'playpause', 'ok');
			}
			return;
		}

		try {
			const result = await startPlayback();
			if (isSocket(connection)) {
				if (result === 'started') {
					writeResponse(connection, 'playpause', 'ok');
				} else {
					writeResponse(connection, 'playpause', 'error', {
						message: 'nothing_loaded',
					});
				}
			}
		} catch (error) {
			if (isSocket(connection)) {
				writeResponse(
					connection,
					'playpause',
					'error',
					formatPlayerError(error),
				);
			} else {
				console.error('Play/pause failed:', error);
			}
		}
	});

	const shutdown = async () => {
		await player.close();
		process.exit(0);
	};

	process.on('SIGINT', () => {
		shutdown().catch(console.error);
	});
	process.on('SIGTERM', () => {
		shutdown().catch(console.error);
	});
}

main().catch(console.error);
