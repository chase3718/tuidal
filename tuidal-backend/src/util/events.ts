import net from 'net';
import fs from 'fs';
import Player, { type PlayerEvent } from 'mpris-service';

const socketPath = '/tmp/tuidal_socket';

type Subscription = {
	event: string;
	fn: (...args: unknown[]) => void;
};

type CommandPayload = {
	name: string;
	args: string[];
	raw: string;
};

function Events() {
	const logEvents = process.env.TUIDAL_LOG_EVENTS !== 'false';

	const formatLogValue = (value: unknown): unknown => {
		if (value instanceof Error) {
			return { error: value.message };
		}
		if (Buffer.isBuffer(value)) {
			const text = value.toString('utf8').trim();
			return text.length > 200 ? `${text.slice(0, 200)}...` : text;
		}
		if (value instanceof net.Socket) {
			return { socket: true };
		}
		if (typeof value === 'object' && value) {
			try {
				return JSON.parse(JSON.stringify(value));
			} catch {
				return { object: true };
			}
		}
		return value;
	};

	const logEvent = (event: string, args: unknown[]) => {
		if (!logEvents) {
			return;
		}
		const summary = args.map(formatLogValue);
		console.log(`[event] ${event}`, ...summary);
	};

	// [
	//   {
	//     event: String,
	//     fn: () => {}
	//   }
	// ]
	const subscriptions: Subscription[] = [];

	const emit = (event: string, ...args: unknown[]) => {
		logEvent(event, args);
		subscriptions.forEach((sub) => {
			if (sub.event === event) {
				sub.fn(...args);
			}
		});
	};

	if (fs.existsSync(socketPath)) {
		fs.unlinkSync(socketPath);
	}

	const unixServer = net.createServer((connection) => {
		console.log('Client connected');
		emit('socket:connect', connection);

		connection.on('data', (data) => {
			emit('socket:data', data, connection);

			const commands = data
				.toString('utf8')
				.split(/\r?\n/)
				.map((command) => command.trim())
				.filter(Boolean);

			commands.forEach((command) => {
				const [rawName, ...args] = command.split(' ');
				const name = rawName?.toLowerCase();
				if (!name) {
					return;
				}

				const payload: CommandPayload = {
					name,
					args,
					raw: command,
				};

				emit('command', payload, connection);
				emit(name, payload, connection);
			});
		});

		connection.on('end', () => {
			console.log('Client disconnected');
			emit('socket:end', connection);
		});

		connection.on('error', (err) => {
			emit('socket:error', err, connection);
		});
	});

	unixServer.listen(socketPath, () => {
		console.log(`Server listening on UDS path ${socketPath}`);
		emit('socket:listening', socketPath);
	});

	unixServer.on('close', () => {
		console.log('Server closed, socket file unlinked.');
		emit('socket:close');
	});

	var player = Player({
		name: 'nodejs',
		identity: 'Node.js media player',
		supportedUriSchemes: ['file'],
		supportedMimeTypes: ['audio/mpeg', 'application/ogg'],
		supportedInterfaces: ['player'],
	});

	const registerEvents = (events: PlayerEvent[]) => {
		events.forEach((event) => {
			player.on(event, (...args) => emit(event, ...args));
		});
	};

	registerEvents(['raise', 'quit', 'fullscreen']);
	registerEvents([
		'next',
		'previous',
		'pause',
		'playpause',
		'stop',
		'play',
		'seek',
		'open',
		'loopStatus',
		'rate',
		'shuffle',
		'volume',
	]);
	registerEvents(['addTrack', 'removeTrack', 'goTo']);
	registerEvents(['activatePlaylist']);

	const setPlaybackStatus = (status: 'Playing' | 'Paused' | 'Stopped') => {
		player.playbackStatus = status;
	};

	const setMetadata = (metadata: Record<string, unknown>) => {
		player.metadata = metadata;
	};

	const subscribe = (_event: string, _fn: (...args: unknown[]) => void) => {
		subscriptions.push({
			event: _event,
			fn: _fn,
		});
	};

	return { subscribe, setPlaybackStatus, setMetadata };
}

export default Events();
