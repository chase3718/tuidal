import { createAPIClient } from '@tidal-music/api';
import type { CredentialsProvider } from '@tidal-music/common';

export type TidalApiClient = ReturnType<typeof createAPIClient>;

type SearchHit = {
	id: string;
	title: string;
	artistIds: string[];
	type?: string;
	raw: unknown;
};

type IncludedItem = {
	id: string;
	type?: string;
	attributes?: {
		title?: string;
		name?: string;
	};
	relationships?: {
		artists?: {
			data?: { id: string }[];
		};
	};
};

type SearchRelationship = {
	id: string;
	type?: string;
};

const mapSearchHits = (
	relationships: SearchRelationship[],
	included: IncludedItem[],
	fallbackType?: string,
): SearchHit[] =>
	relationships.map((hit) => {
		const item = included.find(
			(i) => i.id === hit.id && (!hit.type || i.type === hit.type),
		);
		const title = item?.attributes?.title ?? item?.attributes?.name ?? '';
		const artistIds =
			item?.relationships?.artists?.data?.map((artist) => artist.id) ?? [];

		return {
			id: hit.id,
			title,
			artistIds,
			type: item?.type ?? hit.type ?? fallbackType,
			raw: item ?? null,
		};
	});

export const createTidalApiClient = (
	provider: CredentialsProvider,
): TidalApiClient => createAPIClient(provider);

const OPEN_API_BASE = 'https://openapi.tidal.com/v2';
const V1_API_BASE = 'https://api.tidal.com/v1';
const RETRY_DELAY_MS = 750;
const MAX_RETRIES = 2;

export type ApiQueryParams = Record<
	string,
	string | number | boolean | string[] | undefined
>;

type ApiError = Error & { status?: number };

const resolveCountryCode = (override?: string): string =>
	override ??
	process.env.TUIDAL_COUNTRY_CODE ??
	process.env.TIDAL_COUNTRY_OVERRIDE ??
	'NO';

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

const apiGet = async (
	path: string,
	params: ApiQueryParams,
	token: string,
): Promise<unknown> => {
	const url = new URL(`${OPEN_API_BASE}${path}`);
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined) {
			continue;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				url.searchParams.append(key, String(item));
			}
		} else {
			url.searchParams.set(key, String(value));
		}
	}

	const res = await fetch(url.toString(), {
		headers: {
			accept: 'application/vnd.api+json',
			authorization: `Bearer ${token}`,
		},
	});

	const payload = await res.json().catch(() => ({}));
	if (!res.ok || (payload?.errors && payload.errors.length)) {
		const err = new Error(
			`Tidal API error: ${res.status} ${JSON.stringify(
				payload?.errors ?? [],
			)}`,
		) as ApiError;
		err.status = res.status;
		throw err;
	}

	return payload;
};

export type ApiBase = 'openapi' | 'v1';

export type ApiCallOptions = {
	base?: ApiBase;
	method?: string;
	path: string;
	query?: ApiQueryParams;
	headers?: Record<string, string>;
	body?: unknown;
};

export type ApiCallResult = {
	status: number;
	ok: boolean;
	data: unknown;
	headers: Record<string, string>;
};

const normalizePath = (path: string): string => {
	const trimmed = path.trim();
	if (!trimmed) {
		throw new Error('API path is required.');
	}
	if (/^https?:\/\//i.test(trimmed)) {
		throw new Error('API path must be relative (for example /tracks/123).');
	}
	return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
};

const buildQueryParams = (params?: ApiQueryParams): URLSearchParams => {
	const searchParams = new URLSearchParams();
	if (!params) {
		return searchParams;
	}
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined) {
			continue;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				searchParams.append(key, String(item));
			}
		} else {
			searchParams.set(key, String(value));
		}
	}
	return searchParams;
};

const mergeHeaders = (
	base: Record<string, string>,
	extra?: Record<string, string>,
): Record<string, string> => {
	const merged: Record<string, string> = { ...base };
	if (!extra) {
		return merged;
	}
	for (const [key, value] of Object.entries(extra)) {
		if (value === undefined || value === null) {
			continue;
		}
		merged[key] = String(value);
	}
	return merged;
};

export const callTidalApi = async (
	provider: CredentialsProvider,
	options: ApiCallOptions,
): Promise<ApiCallResult> => {
	const credentials = await provider.getCredentials();
	const token = credentials?.token;
	if (!token) {
		throw new Error('User login required (missing access token).');
	}

	const base = options.base === 'v1' ? 'v1' : 'openapi';
	const baseUrl = base === 'v1' ? V1_API_BASE : OPEN_API_BASE;
	const path = normalizePath(options.path);
	const url = new URL(`${baseUrl}${path}`);
	const query = buildQueryParams(options.query);
	if (query.toString()) {
		url.search = query.toString();
	}

	const method = (options.method ?? 'GET').toUpperCase();
	const defaultHeaders: Record<string, string> = {
		accept: base === 'v1' ? 'application/json' : 'application/vnd.api+json',
		authorization: `Bearer ${token}`,
	};

	const headers = mergeHeaders(defaultHeaders, options.headers);

	const hasBody = options.body !== undefined && options.body !== null;
	if (hasBody && (method === 'GET' || method === 'HEAD')) {
		throw new Error(`Body is not allowed for ${method} requests.`);
	}

	let body: string | undefined;
	if (hasBody) {
		body =
			typeof options.body === 'string'
				? options.body
				: JSON.stringify(options.body);
		const hasContentType = Object.keys(headers).some(
			(key) => key.toLowerCase() === 'content-type',
		);
		if (!hasContentType) {
			headers['content-type'] = 'application/json';
		}
	}

	const response = await fetch(url.toString(), {
		method,
		headers,
		body,
	});

	const responseHeaders: Record<string, string> = {};
	response.headers.forEach((value, key) => {
		responseHeaders[key] = value;
	});

	const text = await response.text();
	let data: unknown = null;
	if (text) {
		try {
			data = JSON.parse(text);
		} catch {
			data = text;
		}
	}

	return {
		status: response.status,
		ok: response.ok,
		data,
		headers: responseHeaders,
	};
};

const extractUrlFromManifest = (manifest: string): string | undefined => {
	const decoded = decodeManifestString(manifest);
	const jsonUrl = extractUrlFromJson(decoded);
	if (jsonUrl) {
		return jsonUrl;
	}
	const lines = decoded
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	return lines.find((line) => /^https?:\/\//.test(line));
};

const decodeManifestString = (manifest: string): string => {
	const trimmed = String(manifest).trim();
	if (!trimmed) {
		return trimmed;
	}
	const looksBase64 = /^[A-Za-z0-9+/=]+$/.test(trimmed);
	if (!looksBase64) {
		return trimmed;
	}
	try {
		return Buffer.from(trimmed, 'base64').toString('utf8').trim();
	} catch {
		return trimmed;
	}
};

const extractUrlFromJson = (payload: string): string | null => {
	try {
		const parsed = JSON.parse(payload) as {
			url?: string;
			urls?: string[];
			streams?: Array<{ url?: string }>;
		};
		if (Array.isArray(parsed.urls) && parsed.urls.length > 0) {
			return String(parsed.urls[0]);
		}
		if (typeof parsed.url === 'string') {
			return parsed.url;
		}
		if (Array.isArray(parsed.streams) && parsed.streams.length > 0) {
			const streamUrl = parsed.streams[0]?.url;
			if (typeof streamUrl === 'string') {
				return streamUrl;
			}
		}
		return null;
	} catch {
		return null;
	}
};

const fetchPlaybackInfoV1 = async (
	trackId: string,
	countryCode: string,
	token: string,
): Promise<string | null> => {
	const url = new URL(
		`${V1_API_BASE}/tracks/${encodeURIComponent(trackId)}/playbackinfopostpaywall`,
	);
	url.searchParams.set('audioquality', 'HIGH');
	url.searchParams.set('playbackmode', 'STREAM');
	url.searchParams.set('assetpresentation', 'FULL');
	url.searchParams.set('countryCode', countryCode);

	const res = await fetch(url.toString(), {
		headers: {
			accept: 'application/json',
			authorization: `Bearer ${token}`,
		},
	});

	if (!res.ok) {
		return null;
	}

	const payload = (await res.json().catch(() => ({}))) as {
		url?: string;
		manifest?: string;
	};
	if (payload.url) {
		return payload.url;
	}
	if (payload.manifest) {
		return extractUrlFromManifest(payload.manifest) ?? null;
	}
	return null;
};

export const searchTopHits = async (
	client: TidalApiClient,
	query: string,
	countryCode = 'NO',
): Promise<{ hits: SearchHit[]; error: unknown | null }> => {
	const { data, error } = await client.GET('/searchResults/{id}', {
		params: {
			path: { id: query },
			query: { countryCode, include: 'topHits' },
		},
	});

	if (error) {
		return { hits: [], error };
	}

	const hits = (data?.data?.relationships?.topHits?.data ?? []) as SearchRelationship[];
	const included = (data?.included ?? []) as IncludedItem[];
	return { hits: mapSearchHits(hits, included, 'topHits'), error: null };
};

export const searchByType = async (
	client: TidalApiClient,
	query: string,
	type: 'albums' | 'artists' | 'playlists' | 'tracks' | 'videos',
	countryCode = 'NO',
): Promise<{ hits: SearchHit[]; error: unknown | null }> => {
	const { data, error } = await client.GET('/searchResults/{id}', {
		params: {
			path: { id: query },
			query: { countryCode, include: [type] },
		},
	});

	if (error) {
		return { hits: [], error };
	}

	const relationships = (data?.data?.relationships ?? {}) as Record<
		string,
		{ data?: SearchRelationship[] }
	>;
	const hits = (relationships[type]?.data ?? []) as SearchRelationship[];
	const included = (data?.included ?? []) as IncludedItem[];

	return { hits: mapSearchHits(hits, included, type), error: null };
};

export const getTrack = async (
	client: TidalApiClient,
	id: string,
	countryCode = 'NO',
): Promise<{ track: unknown | null; error: unknown | null }> => {
	const { data, error } = await client.GET('/tracks/{id}', {
		params: {
			path: { id },
			query: { countryCode, include: ['artists', 'albums'] },
		},
	});

	if (error) {
		return { track: null, error };
	}

	return { track: data ?? null, error: null };
};

export const getTrackManifestUrl = async (
	provider: CredentialsProvider,
	trackId: string,
	countryOverride?: string,
): Promise<string> => {
	const credentials = await provider.getCredentials();
	const token = credentials?.token;
	if (!token) {
		throw new Error('User login required (missing access token).');
	}

	const countryCode = resolveCountryCode(countryOverride);

	for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
		try {
			const params: ApiQueryParams = {
				countryCode,
				manifestType: 'HLS',
				formats: ['AACLC'],
				uriScheme: 'HTTPS',
				usage: 'PLAYBACK',
				adaptive: true,
				'fields[trackManifests]': [
					'uri',
					'manifest',
					'manifestMimeType',
					'manifestType',
				],
			};

			const res = (await apiGet(
				`/trackManifests/${encodeURIComponent(trackId)}`,
				params,
				token,
			)) as {
				data?: { attributes?: { uri?: string; manifest?: string } } | Array<{
					attributes?: { uri?: string; manifest?: string };
				}>;
			};

			const data = Array.isArray(res.data) ? res.data[0] : res.data;
			const attrs = data?.attributes ?? {};

			if (attrs.uri) {
				return attrs.uri;
			}
			if (attrs.manifest) {
				const extracted = extractUrlFromManifest(attrs.manifest);
				if (extracted) {
					return extracted;
				}
			}

			const fallback = await fetchPlaybackInfoV1(trackId, countryCode, token);
			if (fallback) {
				return fallback;
			}

			throw new Error('Missing track manifest URI.');
		} catch (error) {
			const err = error as ApiError;
			if (err.status === 429 && attempt < MAX_RETRIES) {
				await sleep(RETRY_DELAY_MS * (attempt + 1));
				continue;
			}
			const fallback = await fetchPlaybackInfoV1(
				trackId,
				countryCode,
				token,
			);
			if (fallback) {
				return fallback;
			}
			throw error;
		}
	}

	throw new Error('Failed to fetch track manifest.');
};
