import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type LocalStorageLike = {
	getItem: (key: string) => string | null;
	setItem: (key: string, value: string) => void;
	removeItem: (key: string) => void;
};

declare global {
	// eslint-disable-next-line no-var
	var localStorage: LocalStorageLike | undefined;
}

const storagePath = (() => {
	if (process.env.TUIDAL_STORAGE_PATH) {
		return process.env.TUIDAL_STORAGE_PATH;
	}

	const xdgDataHome =
		process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share');

	return path.join(xdgDataHome, 'tuidal', 'credentials.json');
})();

const loadStore = (): Record<string, string> => {
	try {
		if (!fs.existsSync(storagePath)) {
			return {};
		}
		const raw = fs.readFileSync(storagePath, 'utf8');
		const parsed = JSON.parse(raw);
		return typeof parsed === 'object' && parsed ? parsed : {};
	} catch {
		return {};
	}
};

const persistStore = (store: Record<string, string>): void => {
	try {
		fs.mkdirSync(path.dirname(storagePath), { recursive: true });
		fs.writeFileSync(storagePath, JSON.stringify(store), 'utf8');
	} catch {
		// Best-effort persistence for local dev.
	}
};

const ensureLocalStorage = (): void => {
	if (
		globalThis.localStorage &&
		typeof globalThis.localStorage.getItem === 'function'
	) {
		return;
	}

	const store = loadStore();

	const localStorage: LocalStorageLike = {
		getItem: (key) => (key in store ? store[key] : null),
		setItem: (key, value) => {
			store[key] = value;
			persistStore(store);
		},
		removeItem: (key) => {
			delete store[key];
			persistStore(store);
		},
	};

	globalThis.localStorage = localStorage;
};

ensureLocalStorage();

export {};
