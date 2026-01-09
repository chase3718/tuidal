import {TextInput} from '@inkjs/ui';
import {Box, Text, useFocus, useInput} from 'ink';
import {useEffect, useState} from 'react';
import {useSocket} from '../../contexts/socket.js';
import SearchResult from './searchResult.js';
import type {SearchHit} from './types.js';

const isSearchHitArray = (value: unknown): value is SearchHit[] =>
	Array.isArray(value) &&
	value.every(
		item =>
			typeof item === 'object' &&
			item !== null &&
			'title' in item &&
			typeof (item as {title?: unknown}).title === 'string',
	);

const getHits = (data: unknown): SearchHit[] | null => {
	if (!data || typeof data !== 'object') {
		return null;
	}

	const hits = (data as {hits?: unknown}).hits;
	return isSearchHitArray(hits) ? hits : null;
};

export default function SearchBar({}: {}) {
	const {isFocused} = useFocus({id: 'search'});
	const {sendLine, lastResponse} = useSocket();
	const [searchInput, setSearchInput] = useState<string>('');
	const [searchResult, setSearchResult] = useState<SearchHit[]>([]);

	useInput((_input, key) => {
		if (!isFocused) {
			return;
		}

		if (key.return && searchInput.trim()) {
			sendLine(`search ${searchInput.trim()}`);
		}
	});

	useEffect(() => {
		if (!lastResponse || lastResponse.command !== 'search') {
			return;
		}

		const hits = getHits(lastResponse.data);
		setSearchResult(hits ?? []);
	}, [lastResponse]);

	return (
		<Box flexDirection="column" flexGrow={1}>
			<Box
				borderStyle="round"
				borderColor="white"
				flexDirection="row"
				paddingLeft={2}
				justifyContent="space-between"
				minHeight={3}
			>
				<TextInput
					isDisabled={!isFocused}
					placeholder="/ to Search"
					onChange={setSearchInput}
				/>
				<Box minHeight={1} width={2}>
					<Text color="gray"></Text>
				</Box>
			</Box>

			<SearchResult data={searchResult} />
		</Box>
	);
}
