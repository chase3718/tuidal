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
import { createTidalPlayerHost } from './tidal/player-host.js';
import type { PlaybackState } from '@tidal-music/player';

type UserCredentials = {
	token?: string;
	userId?: string;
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
	const authState = createAuthState();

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

	Events.subscribe('auth', (connection) => {
		if (!connection || typeof (connection as Socket).write !== 'function') {
			return;
		}

		handleAuthRequest(connection as Socket).catch((error) => {
			const message = error instanceof Error ? error.message : String(error);
			console.error('Auth request failed:', message);
		});
	});

	await waitForUserAuth(authProvider);

	const player = await createTidalPlayerHost(authProvider);

	player.on('playback-state-change', (detail) => {
		if (detail && typeof detail === 'object' && 'state' in detail) {
			const state = (detail as { state?: PlaybackState }).state;
			if (state) {
				Events.setPlaybackStatus(toPlaybackStatus(state));
			}
		}
	});

	const run = (promise: Promise<unknown>) => {
		promise.catch(console.error);
	};

	Events.subscribe('play', () => run(player.play()));
	Events.subscribe('pause', () => run(player.pause()));
	Events.subscribe('stop', () => run(player.pause()));
	Events.subscribe('playpause', () => {
		if (player.getPlaybackState() === 'PLAYING') {
			run(player.pause());
			return;
		}
		run(player.play());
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
