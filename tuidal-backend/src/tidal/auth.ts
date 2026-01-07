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
};

const defaultStorageKey = 'clientCredentials';

const resolveConfig = (overrides?: Partial<AuthConfig>): AuthConfig => {
	const clientId = overrides?.clientId ?? process.env.CLIENT_ID;
	const clientSecret = overrides?.clientSecret ?? process.env.CLIENT_SECRET;
	const credentialsStorageKey =
		overrides?.credentialsStorageKey ?? defaultStorageKey;

	if (!clientId || !clientSecret) {
		throw new Error('Client Id or Secret not set in env');
	}

	return { clientId, clientSecret, credentialsStorageKey };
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
