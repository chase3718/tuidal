import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from 'react';
import net from 'node:net';

type SocketStatus = 'idle' | 'connecting' | 'connected' | 'error' | 'closed';

type SocketResponse = {
	type: 'response';
	command: string;
	status: 'ok' | 'error';
	data?: unknown;
};

type SocketEvent = {
	type: 'event';
	event: string;
	data?: unknown;
};

type SocketAuth = {
	type: 'auth';
	status: 'login' | 'success' | 'error';
	loginUrl?: string;
	redirectUri?: string;
	message?: string;
};

type SocketMessage = SocketResponse | SocketEvent | SocketAuth;

type PendingRequest = {
	resolve: (value: SocketResponse) => void;
	reject: (error: Error) => void;
	timeoutId?: ReturnType<typeof setTimeout>;
};

type SocketContextValue = {
	status: SocketStatus;
	error: string | null;
	socketPath: string;
	lastResponse: SocketResponse | null;
	lastEvent: SocketEvent | null;
	authState: SocketAuth | null;
	sendLine: (line: string) => void;
	sendCommand: (
		command: string,
		payload?: unknown,
		options?: {timeoutMs?: number},
	) => Promise<SocketResponse>;
	reconnect: () => void;
	disconnect: () => void;
};

type SocketProviderProps = {
	children: ReactNode;
	socketPath?: string;
	autoConnect?: boolean;
};

const resolveDefaultSocketPath = (): string => {
	const globalProcess = (
		globalThis as {process?: {env?: Record<string, string | undefined>}}
	).process;
	return globalProcess?.env?.['TUIDAL_SOCKET_PATH'] ?? '/tmp/tuidal_socket';
};

const DEFAULT_SOCKET_PATH = resolveDefaultSocketPath();

const SocketContext = createContext<SocketContextValue | null>(null);

const parseMessage = (line: string): SocketMessage | null => {
	const trimmed = line.trim();
	if (!trimmed) {
		return null;
	}
	try {
		return JSON.parse(trimmed) as SocketMessage;
	} catch {
		return null;
	}
};

export const SocketProvider = ({
	children,
	socketPath = DEFAULT_SOCKET_PATH,
	autoConnect = true,
}: SocketProviderProps) => {
	const [status, setStatus] = useState<SocketStatus>('idle');
	const [error, setError] = useState<string | null>(null);
	const [lastResponse, setLastResponse] = useState<SocketResponse | null>(null);
	const [lastEvent, setLastEvent] = useState<SocketEvent | null>(null);
	const [authState, setAuthState] = useState<SocketAuth | null>(null);

	const socketRef = useRef<net.Socket | null>(null);
	const bufferRef = useRef('');
	const pendingRef = useRef<Map<string, PendingRequest[]>>(new Map());

	const rejectAllPending = useCallback((err: Error) => {
		pendingRef.current.forEach(queue => {
			queue.forEach(pending => {
				if (pending.timeoutId) {
					clearTimeout(pending.timeoutId);
				}
				pending.reject(err);
			});
		});
		pendingRef.current.clear();
	}, []);

	const handleMessage = useCallback((message: SocketMessage) => {
		if (message.type === 'response') {
			setLastResponse(message);
			const queue = pendingRef.current.get(message.command);
			if (queue && queue.length > 0) {
				const pending = queue.shift();
				if (pending) {
					if (pending.timeoutId) {
						clearTimeout(pending.timeoutId);
					}
					pending.resolve(message);
				}
				if (queue.length === 0) {
					pendingRef.current.delete(message.command);
				}
			}
			return;
		}
		if (message.type === 'event') {
			setLastEvent(message);
			return;
		}
		if (message.type === 'auth') {
			setAuthState(message);
		}
	}, []);

	const handleData = useCallback(
		(chunk: Buffer) => {
			bufferRef.current += chunk.toString('utf8');
			const parts = bufferRef.current.split(/\r?\n/);
			bufferRef.current = parts.pop() ?? '';
			for (const part of parts) {
				const parsed = parseMessage(part);
				if (parsed) {
					handleMessage(parsed);
				}
			}
		},
		[handleMessage],
	);

	const connect = useCallback(() => {
		if (socketRef.current) {
			return;
		}
		setStatus('connecting');
		setError(null);

		const socket = net.createConnection(socketPath);
		socketRef.current = socket;

		socket.on('connect', () => {
			setStatus('connected');
			setError(null);
		});

		socket.on('data', handleData);

		socket.on('error', err => {
			setStatus('error');
			setError(err.message);
			rejectAllPending(err);
		});

		socket.on('close', () => {
			setStatus('closed');
			socketRef.current = null;
			rejectAllPending(new Error('socket_closed'));
		});
	}, [handleData, rejectAllPending, socketPath]);

	const disconnect = useCallback(() => {
		const socket = socketRef.current;
		if (!socket) {
			return;
		}
		socketRef.current = null;
		socket.removeAllListeners();
		socket.destroy();
		setStatus('closed');
		rejectAllPending(new Error('socket_closed'));
	}, [rejectAllPending]);

	const reconnect = useCallback(() => {
		disconnect();
		connect();
	}, [connect, disconnect]);

	const sendLine = useCallback(
		(line: string) => {
			const socket = socketRef.current;
			if (!socket || status !== 'connected') {
				throw new Error('socket_not_connected');
			}
			socket.write(`${line}\n`);
		},
		[status],
	);

	const sendCommand = useCallback(
		(
			command: string,
			payload?: unknown,
			options?: {timeoutMs?: number},
		): Promise<SocketResponse> =>
			new Promise((resolve, reject) => {
				const socket = socketRef.current;
				if (!socket || status !== 'connected') {
					reject(new Error('socket_not_connected'));
					return;
				}

				const removePending = (pending: PendingRequest) => {
					if (pending.timeoutId) {
						clearTimeout(pending.timeoutId);
						pending.timeoutId = undefined;
					}
					const currentQueue = pendingRef.current.get(command);
					if (!currentQueue) {
						return;
					}
					const index = currentQueue.indexOf(pending);
					if (index >= 0) {
						currentQueue.splice(index, 1);
					}
					if (currentQueue.length === 0) {
						pendingRef.current.delete(command);
					}
				};

				const line =
					payload === undefined
						? command
						: `${command} ${JSON.stringify(payload)}`;

				const pending: PendingRequest = {resolve, reject};
				if (options?.timeoutMs) {
					pending.timeoutId = setTimeout(() => {
						removePending(pending);
						reject(new Error('socket_response_timeout'));
					}, options.timeoutMs);
				}

				const queue = pendingRef.current.get(command) ?? [];
				queue.push(pending);
				pendingRef.current.set(command, queue);

				socket.write(`${line}\n`, err => {
					if (!err) {
						return;
					}
					removePending(pending);
					reject(err);
				});
			}),
		[status],
	);

	useEffect(() => {
		if (autoConnect) {
			connect();
		}
		return () => {
			disconnect();
		};
	}, [autoConnect, connect, disconnect]);

	const value = useMemo<SocketContextValue>(
		() => ({
			status,
			error,
			socketPath,
			lastResponse,
			lastEvent,
			authState,
			sendLine,
			sendCommand,
			reconnect,
			disconnect,
		}),
		[
			status,
			error,
			socketPath,
			lastResponse,
			lastEvent,
			authState,
			sendLine,
			sendCommand,
			reconnect,
			disconnect,
		],
	);

	return (
		<SocketContext.Provider value={value}>{children}</SocketContext.Provider>
	);
};

export const useSocket = (): SocketContextValue => {
	const ctx = useContext(SocketContext);
	if (!ctx) {
		throw new Error('useSocket must be used within a SocketProvider');
	}
	return ctx;
};
