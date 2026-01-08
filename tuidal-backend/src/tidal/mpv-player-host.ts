import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { CredentialsProvider } from '@tidal-music/common';
import type { MediaProduct, PlaybackContext, PlaybackState } from '@tidal-music/player';

import { getTrackManifestUrl } from './api.js';
import { MpvController } from './mpv-controller.js';

type MpvPlayerHostOptions = {
	mpvPath?: string;
	mpvArgs?: string[];
};

type EndedDetail = {
	mediaProduct: MediaProduct;
	reason: 'completed' | 'error' | 'skip';
};

const buildPlaybackContext = (
	mediaProduct: MediaProduct,
	assetPosition: number,
	duration: number,
): PlaybackContext => ({
	actualAssetPresentation: 'FULL',
	actualAudioMode: null,
	actualAudioQuality: null,
	actualDuration: Number.isFinite(duration) ? duration : 0,
	actualProductId: String(mediaProduct.productId),
	actualStreamType: null,
	actualVideoQuality: null,
	assetPosition,
	bitDepth: null,
	codec: null,
	playbackSessionId: randomUUID(),
	sampleRate: null,
});

export class MpvPlayerHost extends EventEmitter {
	private readonly mpv: MpvController;
	private playbackState: PlaybackState = 'IDLE';
	private currentMediaProduct: MediaProduct | null = null;
	private playbackContext: PlaybackContext | null = null;
	private nextMediaProduct: MediaProduct | null = null;

	constructor(
		private readonly credentialsProvider: CredentialsProvider,
		options: MpvPlayerHostOptions = {},
	) {
		super();
		this.mpv = new MpvController({
			mpvPath: options.mpvPath,
			mpvArgs: options.mpvArgs,
		});
	}

	static async create(
		credentialsProvider: CredentialsProvider,
		options?: MpvPlayerHostOptions,
	): Promise<MpvPlayerHost> {
		const host = new MpvPlayerHost(credentialsProvider, options);
		await host.init();
		return host;
	}

	getPlaybackState(): PlaybackState {
		return this.playbackState;
	}

	async load(
		mediaProduct: MediaProduct,
		assetPosition = 0,
		_prefetch = false,
	): Promise<void> {
		if (mediaProduct.productType !== 'track') {
			throw new Error('mpv backend only supports track playback.');
		}

		this.nextMediaProduct = null;

		const url = await getTrackManifestUrl(
			this.credentialsProvider,
			mediaProduct.productId,
		);

		await this.mpv.play(url);
		if (assetPosition > 0) {
			await this.mpv.seek(assetPosition, 'absolute');
		}
		await this.mpv.pause(true);

		const duration = await this.safeGetDuration();
		this.currentMediaProduct = mediaProduct;
		this.playbackContext = buildPlaybackContext(
			mediaProduct,
			assetPosition,
			duration,
		);

		this.updatePlaybackState('NOT_PLAYING');
		this.emit('media-product-transition', {
			mediaProduct,
			playbackContext: this.playbackContext,
		});
	}

	async play(): Promise<void> {
		if (!this.currentMediaProduct) {
			throw new Error('No active player');
		}
		await this.mpv.pause(false);
		this.updatePlaybackState('PLAYING');
	}

	async pause(): Promise<void> {
		if (!this.currentMediaProduct) {
			return;
		}
		await this.mpv.pause(true);
		this.updatePlaybackState('NOT_PLAYING');
	}

	async seek(seconds: number): Promise<void> {
		if (!this.currentMediaProduct) {
			throw new Error('No active player');
		}
		await this.mpv.seek(seconds, 'absolute');
		if (this.playbackContext) {
			this.playbackContext.assetPosition = seconds;
		}
	}

	async setNext(
		mediaProduct?: MediaProduct,
		_sessionTags: string[] = [],
	): Promise<void> {
		this.nextMediaProduct = mediaProduct ?? null;
	}

	async getMediaProduct(): Promise<MediaProduct | null> {
		return this.currentMediaProduct;
	}

	async close(): Promise<void> {
		await this.mpv.stop();
	}

	private updatePlaybackState(state: PlaybackState): void {
		if (this.playbackState === state) {
			return;
		}
		this.playbackState = state;
		this.emit('playback-state-change', { state });
	}

	private async safeGetDuration(): Promise<number> {
		try {
			const duration = await this.mpv.getProperty<number>('duration');
			const value = Number(duration);
			return Number.isFinite(value) ? value : 0;
		} catch {
			return 0;
		}
	}

	private async handleEnd(): Promise<void> {
		if (this.currentMediaProduct) {
			const endedDetail: EndedDetail = {
				mediaProduct: this.currentMediaProduct,
				reason: 'completed',
			};
			this.emit('ended', endedDetail);
		}

		if (this.nextMediaProduct) {
			const next = this.nextMediaProduct;
			this.nextMediaProduct = null;
			await this.load(next);
			await this.play();
			return;
		}

		this.currentMediaProduct = null;
		this.playbackContext = null;
		this.updatePlaybackState('IDLE');
	}

	private async init(): Promise<void> {
		await this.mpv.start();

		this.mpv.on('event', (event: { event?: string }) => {
			if (event.event === 'end-file') {
				this.handleEnd().catch((error) => this.emit('error', error));
			}
		});

		this.mpv.on('error', (error) => this.emit('error', error));
		this.mpv.on('exit', (detail) => this.emit('error', detail));
	}
}

export const createMpvPlayerHost = (
	credentialsProvider: CredentialsProvider,
	options?: MpvPlayerHostOptions,
): Promise<MpvPlayerHost> => MpvPlayerHost.create(credentialsProvider, options);
