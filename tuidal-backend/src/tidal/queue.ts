import type { MediaProduct } from '@tidal-music/player';

type QueueOptions = {
	startIndex?: number;
	shuffle?: boolean;
};

export type QueueSnapshot = {
	items: MediaProduct[];
	position: number;
	shuffle: boolean;
	current: MediaProduct | null;
	next: MediaProduct | null;
};

const shuffleIndices = (indices: number[]) => {
	for (let i = indices.length - 1; i > 0; i -= 1) {
		const j = Math.floor(Math.random() * (i + 1));
		[indices[i], indices[j]] = [indices[j], indices[i]];
	}
};

const isSameMediaProduct = (left: MediaProduct, right: MediaProduct): boolean => {
	if (left.referenceId && right.referenceId) {
		return left.referenceId === right.referenceId;
	}
	return (
		left.productId === right.productId && left.productType === right.productType
	);
};

export class PlaybackQueue {
	private items: MediaProduct[] = [];
	private order: number[] = [];
	private position = -1;
	private shuffle = false;
	private referenceSeed = 0;

	setQueue(items: MediaProduct[], options: QueueOptions = {}): QueueSnapshot {
		this.items = items.map((item) => this.ensureReferenceId(item));
		if (typeof options.shuffle === 'boolean') {
			this.shuffle = options.shuffle;
		}
		this.rebuildOrder(options.startIndex ?? 0);
		return this.getSnapshot();
	}

	append(items: MediaProduct[]): QueueSnapshot {
		const normalized = items.map((item) => this.ensureReferenceId(item));
		const startIndex = this.items.length;
		const newIndices = normalized.map((_, index) => startIndex + index);
		if (this.shuffle) {
			shuffleIndices(newIndices);
		}

		this.items = [...this.items, ...normalized];
		this.order = [...this.order, ...newIndices];

		if (this.position === -1 && this.order.length > 0) {
			this.position = 0;
		}

		return this.getSnapshot();
	}

	clear(): QueueSnapshot {
		this.items = [];
		this.order = [];
		this.position = -1;
		return this.getSnapshot();
	}

	setShuffle(enabled: boolean): QueueSnapshot {
		if (this.shuffle === enabled) {
			return this.getSnapshot();
		}

		const hasCurrent = this.position >= 0 && this.position < this.order.length;
		const currentIndex = hasCurrent ? this.order[this.position] : null;

		this.shuffle = enabled;

		if (this.items.length === 0) {
			this.order = [];
			this.position = -1;
			return this.getSnapshot();
		}

		if (enabled) {
			const indices = this.items.map((_, index) => index);
			let current: number | undefined;
			if (currentIndex !== null && currentIndex >= 0) {
				current = indices.splice(currentIndex, 1)[0];
			} else {
				current = indices.shift();
			}
			if (indices.length > 0) {
				shuffleIndices(indices);
			}
			this.order = current !== undefined ? [current, ...indices] : indices;
			this.position = current !== undefined ? 0 : -1;
			return this.getSnapshot();
		}

		this.order = this.items.map((_, index) => index);
		this.position = currentIndex ?? -1;
		return this.getSnapshot();
	}

	toggleShuffle(): QueueSnapshot {
		return this.setShuffle(!this.shuffle);
	}

	getCurrent(): MediaProduct | null {
		if (this.position < 0 || this.position >= this.order.length) {
			return null;
		}
		const index = this.order[this.position];
		return this.items[index] ?? null;
	}

	getNext(): MediaProduct | null {
		if (this.order.length === 0) {
			return null;
		}
		const nextPosition = this.position + 1;
		if (nextPosition < 0 || nextPosition >= this.order.length) {
			return null;
		}
		return this.items[this.order[nextPosition]] ?? null;
	}

	advance(): MediaProduct | null {
		if (this.order.length === 0) {
			return null;
		}
		if (this.position < 0) {
			this.position = 0;
			return this.getCurrent();
		}
		if (this.position + 1 >= this.order.length) {
			return null;
		}
		this.position += 1;
		return this.getCurrent();
	}

	rewind(): MediaProduct | null {
		if (this.order.length === 0) {
			return null;
		}
		if (this.position <= 0) {
			return null;
		}
		this.position -= 1;
		return this.getCurrent();
	}

	syncToMediaProduct(mediaProduct: MediaProduct): boolean {
		const itemIndex = this.items.findIndex((item) =>
			isSameMediaProduct(item, mediaProduct),
		);
		if (itemIndex === -1) {
			return false;
		}
		const orderIndex = this.order.findIndex((index) => index === itemIndex);
		if (orderIndex === -1) {
			return false;
		}
		this.position = orderIndex;
		return true;
	}

	hasItems(): boolean {
		return this.items.length > 0;
	}

	getSnapshot(): QueueSnapshot {
		const orderedItems = this.order.map((index) => this.items[index]);
		return {
			items: orderedItems,
			position: this.position,
			shuffle: this.shuffle,
			current: this.getCurrent(),
			next: this.getNext(),
		};
	}

	private rebuildOrder(startIndex: number) {
		if (this.items.length === 0) {
			this.order = [];
			this.position = -1;
			return;
		}

		const clampedIndex =
			startIndex >= 0 && startIndex < this.items.length ? startIndex : 0;
		const indices = this.items.map((_, index) => index);

		if (this.shuffle) {
			const current = indices.splice(clampedIndex, 1)[0];
			if (indices.length > 0) {
				shuffleIndices(indices);
			}
			this.order = [current, ...indices];
			this.position = 0;
			return;
		}

		this.order = indices;
		this.position = clampedIndex;
	}

	private ensureReferenceId(item: MediaProduct): MediaProduct {
		if (item.referenceId) {
			return item;
		}
		const referenceId = `queue-${Date.now()}-${this.referenceSeed++}`;
		return { ...item, referenceId };
	}
}
