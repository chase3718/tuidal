type EventListenerLike = (event: Event) => void;

declare global {
	// eslint-disable-next-line no-var
	var dispatchEvent: ((event: Event) => boolean) | undefined;
	// eslint-disable-next-line no-var
	var addEventListener:
		| ((type: string, listener: EventListenerLike) => void)
		| undefined;
	// eslint-disable-next-line no-var
	var removeEventListener:
		| ((type: string, listener: EventListenerLike) => void)
		| undefined;
}

const ensureWebEvents = (): void => {
	if (typeof globalThis.dispatchEvent === 'function') {
		return;
	}

	const listeners = new Map<string, Set<EventListenerLike>>();

	const addEventListener = (
		type: string,
		listener: EventListenerLike,
	): void => {
		const existing = listeners.get(type);
		if (existing) {
			existing.add(listener);
			return;
		}
		listeners.set(type, new Set([listener]));
	};

	const removeEventListener = (
		type: string,
		listener: EventListenerLike,
	): void => {
		const existing = listeners.get(type);
		if (!existing) {
			return;
		}
		existing.delete(listener);
		if (existing.size === 0) {
			listeners.delete(type);
		}
	};

	const dispatchEvent = (event: Event): boolean => {
		const existing = listeners.get(event.type);
		if (!existing) {
			return true;
		}
		for (const listener of existing) {
			try {
				listener(event);
			} catch {
				// Swallow listener errors to keep dispatch flow.
			}
		}
		return true;
	};

	globalThis.addEventListener = addEventListener;
	globalThis.removeEventListener = removeEventListener;
	globalThis.dispatchEvent = dispatchEvent;
};

ensureWebEvents();

export {};
