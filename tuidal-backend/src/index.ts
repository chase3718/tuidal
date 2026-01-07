import 'dotenv/config';
import './util/local-storage.js';
import './util/web-events.js';
import { initAuth } from './tidal/auth.js';
import { createTidalApiClient, searchTopHits } from './tidal/api.js';

async function main() {
	const authProvider = await initAuth();
	const apiClient = createTidalApiClient(authProvider);
	const { hits, error } = await searchTopHits(apiClient, 'Seal Point');

	if (error) {
		console.error(error);
		return;
	}

	hits.forEach((hit) => {
		console.log(hit.artistIds, hit.title);
	});
}

main();
