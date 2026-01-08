import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

type MpvControllerOptions = {
	mpvPath?: string;
	mpvArgs?: string[];
};

type PendingRequest = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

export class MpvController extends EventEmitter {
	private process?: ChildProcessWithoutNullStreams;
	private socketPath: string;
	private socket?: net.Socket;
	private pending = new Map<number, PendingRequest>();
	private requestId = 1;
	private readonly mpvPath: string;
	private readonly mpvArgs: string[];

	constructor(options: MpvControllerOptions = {}) {
		super();
		this.mpvPath = options.mpvPath ?? 'mpv';
		this.mpvArgs = options.mpvArgs ?? [];
		this.socketPath = path.join(os.tmpdir(), `tuidal-mpv-${process.pid}.sock`);
	}

	async start(): Promise<void> {
		await this.cleanupSocket();

		this.process = spawn(
			this.mpvPath,
			[
				'--no-video',
				'--idle=yes',
				'--pause',
				`--input-ipc-server=${this.socketPath}`,
				'--audio-display=no',
				'--terminal=no',
				...this.mpvArgs,
			],
			{ stdio: 'ignore' },
		);

		this.process.on('exit', (code, signal) => {
			this.emit('exit', { code, signal });
		});

		await this.connect();
	}

	async stop(): Promise<void> {
		if (this.process) {
			this.process.kill('SIGTERM');
		}
		await this.cleanupSocket();
	}

	async play(url?: string): Promise<void> {
		if (!url) {
			await this.sendCommand(['stop']);
			return;
		}
		await this.sendCommand(['loadfile', url, 'replace']);
	}

	async pause(value: boolean): Promise<void> {
		await this.sendCommand(['set_property', 'pause', Boolean(value)]);
	}

	async seek(
		seconds: number,
		mode: 'absolute' | 'relative' = 'absolute',
	): Promise<void> {
		await this.sendCommand(['seek', Number(seconds), mode]);
	}

	async setVolume(value: number): Promise<void> {
		await this.sendCommand(['set_property', 'volume', Number(value)]);
	}

	async getProperty<T = unknown>(name: string): Promise<T> {
		return (await this.sendCommand(['get_property', name], true)) as T;
	}

	async sendCommand(
		command: unknown[],
		expectResponse = false,
	): Promise<unknown> {
		if (!this.socket) {
			throw new Error('MPV IPC not connected.');
		}
		const requestId = this.requestId++;
		const payload = { command, request_id: requestId };
		const body = `${JSON.stringify(payload)}\n`;

		return new Promise((resolve, reject) => {
			if (expectResponse) {
				this.pending.set(requestId, { resolve, reject });
			} else {
				resolve(undefined);
			}
			this.socket?.write(body);
		});
	}

	private async connect(): Promise<void> {
		const start = Date.now();
		const timeoutMs = 5000;
		while (Date.now() - start < timeoutMs) {
			try {
				await fs.promises.access(this.socketPath, fs.constants.F_OK);
				break;
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		}

		this.socket = net.createConnection(this.socketPath);
		this.socket.on('data', (data) => this.onData(data));
		this.socket.on('error', (err) => this.emit('error', err));
		this.socket.on('close', () => this.emit('close'));
	}

	private onData(data: Buffer): void {
		const lines = data.toString('utf8').split(/\r?\n/).filter(Boolean);
		for (const line of lines) {
			let message: { event?: string; request_id?: number; error?: string; data?: unknown };
			try {
				message = JSON.parse(line) as typeof message;
			} catch {
				continue;
			}

			if (message.request_id && this.pending.has(message.request_id)) {
				const pending = this.pending.get(message.request_id);
				if (!pending) {
					continue;
				}
				this.pending.delete(message.request_id);
				if (message.error && message.error !== 'success') {
					pending.reject(new Error(message.error));
				} else {
					pending.resolve(message.data);
				}
				continue;
			}

			if (message.event) {
				this.emit('event', message);
			}
		}
	}

	private async cleanupSocket(): Promise<void> {
		try {
			await fs.promises.unlink(this.socketPath);
		} catch {
			// Best-effort cleanup.
		}
	}
}
