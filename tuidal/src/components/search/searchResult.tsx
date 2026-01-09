import {Box, measureElement, Text, useFocus, useInput} from 'ink';
import {useEffect, useRef, useState} from 'react';
import {useTerminalSize} from '../../contexts/terminalSize.js';
import type {SearchHit} from './types.js';
import {useSocket} from '../../contexts/socket.js';

const ROW_HEIGHT = 1;
const BORDER_ROWS = 2;

export default function SearchResult({data = []}: {data?: SearchHit[]}) {
	const {isFocused} = useFocus({id: 'searchResults'});
	const boxRef = useRef<any>(null);
	const [visibleRows, setVisibleRows] = useState<number>(0);
	const [cursorIndex, setCursorIndex] = useState<number>(0);
	const [topElement, setTopElement] = useState<number>(0);
	const {width, height} = useTerminalSize();
	const {sendLine} = useSocket();

	useInput((input, key) => {
		if (!isFocused || data.length === 0) {
			return;
		}

		if (key.downArrow || input === 'j') {
			setCursorIndex(prev => Math.min(prev + 1, data.length - 1));
		}
		if (key.upArrow || input === 'k') {
			setCursorIndex(prev => Math.max(prev - 1, 0));
		}
		if (key.return && data) {
			const id = data[cursorIndex]!.id;
			sendLine(
				`load {"productId":"${id}","productType":"track","sourceId":"search","sourceType":"SEARCH","assetPosition":0}`,
			);
		}
	});

	useEffect(() => {
		if (!boxRef.current) {
			return;
		}

		const {height} = measureElement(boxRef.current);
		const availableRows = Math.max(height - BORDER_ROWS, 0);
		setVisibleRows(Math.floor(availableRows / ROW_HEIGHT));
	}, [width, height, data.length]);

	useEffect(() => {
		if (data.length === 0) {
			setCursorIndex(0);
			setTopElement(0);
			return;
		}

		setCursorIndex(prev => Math.min(prev, data.length - 1));
	}, [data.length]);

	useEffect(() => {
		if (visibleRows <= 0 || data.length === 0) {
			return;
		}

		const maxTop = Math.max(data.length - visibleRows, 0);
		setTopElement(prev => {
			if (cursorIndex < prev) {
				return cursorIndex;
			}
			if (cursorIndex >= prev + visibleRows) {
				return Math.min(cursorIndex - visibleRows + 1, maxTop);
			}
			return Math.min(prev, maxTop);
		});
	}, [cursorIndex, data.length, visibleRows]);

	const visibleData =
		visibleRows > 0 ? data.slice(topElement, topElement + visibleRows) : [];

	return (
		<Box
			ref={boxRef}
			overflow="hidden"
			borderStyle="round"
			borderColor="white"
			flexDirection="column"
			flexGrow={1}
			minHeight={2}
		>
			{visibleData.map((row, idx) => {
				const rowIndex = topElement + idx;
				return (
					<Box key={`${row.title}-${rowIndex}`} minHeight={1} flexShrink={0}>
						<Text
							color={isFocused && rowIndex === cursorIndex ? 'white' : 'gray'}
						>
							{row.title}
						</Text>
					</Box>
				);
			})}
		</Box>
	);
}
