import { createAPIClient } from '@tidal-music/api';
import type { CredentialsProvider } from '@tidal-music/common';

export type TidalApiClient = ReturnType<typeof createAPIClient>;

type SearchHit = {
	id: string;
	title: string;
	artistIds: string[];
	raw: unknown;
};

type IncludedItem = {
	id: string;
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

export const createTidalApiClient = (
	provider: CredentialsProvider,
): TidalApiClient => createAPIClient(provider);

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

	const hits = (data?.data?.relationships?.topHits?.data ?? []) as {
		id: string;
	}[];
	const included = (data?.included ?? []) as IncludedItem[];

	const mapped: SearchHit[] = hits.map((hit) => {
		const item = included.find((i) => i.id === hit.id);
		const title = item?.attributes?.title ?? item?.attributes?.name ?? '';
		const artistIds =
			item?.relationships?.artists?.data?.map((artist) => artist.id) ?? [];

		return {
			id: hit.id,
			title,
			artistIds,
			raw: item ?? null,
		};
	});

	return { hits: mapped, error: null };
};
