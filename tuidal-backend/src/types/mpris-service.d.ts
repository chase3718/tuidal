declare module 'mpris-service' {
	export type PlayerEvent =
		| 'raise'
		| 'quit'
		| 'fullscreen'
		| 'next'
		| 'previous'
		| 'pause'
		| 'playpause'
		| 'stop'
		| 'play'
		| 'seek'
		| 'open'
		| 'loopStatus'
		| 'rate'
		| 'shuffle'
		| 'volume'
		| 'addTrack'
		| 'removeTrack'
		| 'goTo'
		| 'activatePlaylist';

	type PlayerOptions = {
		name: string;
		identity: string;
		supportedUriSchemes?: string[];
		supportedMimeTypes?: string[];
		supportedInterfaces?: string[];
	};

	type Player = {
		on(event: PlayerEvent, handler: (...args: unknown[]) => void): void;
		objectPath(path: string): string;
		metadata: Record<string, unknown>;
		playbackStatus: string;
	};

	function Player(options: PlayerOptions): Player;

	export default Player;
}
