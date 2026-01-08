import {
	credentialsProvider,
	finalizeDeviceLogin,
	finalizeLogin,
	init,
	initializeDeviceLogin,
	initializeLogin,
	type DeviceAuthorizationResponse,
} from '@tidal-music/auth';

type AuthConfig = {
	clientId: string;
	clientSecret: string;
	credentialsStorageKey: string;
	clientUniqueKey?: string;
	scopes?: string[];
};

const defaultStorageKey = 'clientCredentials';

const parseScopes = (raw?: string): string[] | undefined => {
	if (!raw) {
		return undefined;
	}

	const scopes = raw
		.split(/[\s,]+/)
		.map((scope) => scope.trim())
		.filter(Boolean);

	return scopes.length ? Array.from(new Set(scopes)) : undefined;
};

const resolveConfig = (overrides?: Partial<AuthConfig>): AuthConfig => {
	const clientId =
		overrides?.clientId ??
		process.env.CLIENT_ID ??
		process.env.TIDAL_CLIENT_ID;
	const clientSecret =
		overrides?.clientSecret ??
		process.env.CLIENT_SECRET ??
		process.env.TIDAL_CLIENT_SECRET;
	const credentialsStorageKey =
		overrides?.credentialsStorageKey ??
		process.env.TIDAL_CREDENTIALS_KEY ??
		defaultStorageKey;
	const clientUniqueKey =
		overrides?.clientUniqueKey ?? process.env.TIDAL_CLIENT_UNIQUE_KEY;
	const scopes =
		overrides?.scopes ??
		parseScopes(process.env.TIDAL_SCOPE ?? process.env.TUIDAL_SCOPE);

	if (!clientId || !clientSecret) {
		throw new Error(
			'Client Id or Secret not set in env (CLIENT_ID/CLIENT_SECRET or TIDAL_CLIENT_ID/TIDAL_CLIENT_SECRET).',
		);
	}

	return {
		clientId,
		clientSecret,
		credentialsStorageKey,
		clientUniqueKey,
		scopes,
	};
};

export const initAuth = async (
	overrides?: Partial<AuthConfig>,
): Promise<typeof credentialsProvider> => {
	const config = resolveConfig(overrides);
	await init(config);
	return credentialsProvider;
};

export const beginUserLogin = async (
	redirectUri: string,
	overrides?: Partial<AuthConfig>,
): Promise<string> => {
	const config = resolveConfig(overrides);
	await init(config);
	return initializeLogin({ redirectUri });
};

export const completeUserLogin = async (
	loginResponseQuery: string,
): Promise<void> => {
	await finalizeLogin(loginResponseQuery);
};

export const beginDeviceLogin = async (
	overrides?: Partial<AuthConfig>,
): Promise<DeviceAuthorizationResponse> => {
	const config = resolveConfig(overrides);
	await init(config);
	return initializeDeviceLogin();
};

export const completeDeviceLogin = async (): Promise<void> => {
	await finalizeDeviceLogin();
};

export { credentialsProvider };
