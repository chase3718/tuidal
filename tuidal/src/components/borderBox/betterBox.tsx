import {Box, BoxProps, Text} from 'ink';
import {Fragment, ReactNode, useMemo} from 'react';

type BetterBoxProps = Omit<BoxProps, 'children' | 'width' | 'boxHeight'> & {
	width?: number;
	height?: number;
	top?: BorderText;
	bottom?: BorderText;
	left?: BorderText;
	right?: BorderText;
	children?: ReactNode;
};

type BorderText = string | string[];

const border = {
	topLeft: '╭',
	topRight: '╮',
	bottomLeft: '╰',
	bottomRight: '╯',
	top: '─',
	bottom: '─',
	left: '│',
	right: '│',
};

export default function BetterBox({
	width = 0,
	height = 0,
	children,
	top,
	bottom,
	left,
	right,
}: BetterBoxProps) {
	const boxWidth = useMemo(
		() => Math.max(width, requiredWidth(top, bottom)),
		[top, bottom, width],
	);
	const boxHeight = useMemo(
		() => Math.max(height, requiredHeight(left, right)),
		[left, right, height],
	);

	const topLine = (
		<Text>
			{border.topLeft}
			{buildHorizontalLine(boxWidth, top, border.top)}
			{border.topRight}
		</Text>
	);
	const bottomLine = (
		<Text>
			{border.bottomLeft}
			{buildHorizontalLine(boxWidth, bottom, border.bottom)}
			{border.bottomRight}
		</Text>
	);

	const leftLine = buildVerticalLine(boxHeight, left, border.left);
	const rightLine = buildVerticalLine(boxHeight, right, border.right);

	return (
		<Box width={boxWidth} height={boxHeight} flexDirection="column">
			{topLine}
			<Box flexDirection="row">
				<Box width={1} height={boxHeight - 2}>
					<Text>{leftLine}</Text>
				</Box>
				<Box width={boxWidth - 2} height={boxHeight - 2}>
					{children}
				</Box>
				<Box width={1} height={boxHeight - 2}>
					<Text>{rightLine}</Text>
				</Box>
			</Box>
			<Text color="white">{bottomLine}</Text>
		</Box>
	);
}

const buildHorizontalLine = (
	width: number,
	text: BorderText | undefined,
	lineChar: string,
): ReactNode => {
	if (width <= 2) return '';
	if (!text) return lineChar.repeat(width - 2);

	if (typeof text === 'string') {
		return (
			<>
				{lineChar}
				<Text>{text}</Text>
				{lineChar.repeat(width - (text.length + 3))}
			</>
		);
	}

	if (Array.isArray(text)) {
		const words = text as string[];
		const reservedSpace = text.join('').length + 4;
		const sectionLength = Math.floor(
			(width - reservedSpace) / (Math.max(text.length, 2) - 1),
		);
		let remainder =
			width - sectionLength * (Math.max(text.length, 2) - 1) - reservedSpace;

		return (
			<>
				{lineChar}
				{words.map((word, index) => (
					<Fragment key={`${word}-${index}`}>
						<Text>{word}</Text>
						{(index < text.length - 1 || text.length === 1) &&
							lineChar.repeat(Math.max(sectionLength, 0))}
						{remainder-- > 0 ? lineChar : ''}
					</Fragment>
				))}
				{lineChar}
			</>
		);
	}

	return '';
};

const buildVerticalLine = (
	height: number,
	text: BorderText | undefined,
	lineChar: string,
) => {
	if (height <= 2) return '';
	if (!text) {
		return lineChar.repeat(height - 2);
	} else if (typeof text === 'string') {
		return `${lineChar}${text}${lineChar.repeat(height - (text.length + 3))}`;
	} else if (Array.isArray(text)) {
		const words = text as string[];
		const reservedSpace = text.join('').length + 4;
		const sectionLength = Math.floor(
			(height - reservedSpace) / (Math.max(text.length, 2) - 1),
		);
		let remainder =
			height - sectionLength * (Math.max(text.length, 2) - 1) - reservedSpace;

		return (
			<>
				{lineChar}
				{words.map((word, index) => (
					<Fragment key={`${word}-${index}`}>
						<Text>{word}</Text>
						{(index < text.length - 1 || text.length === 1) &&
							lineChar.repeat(Math.max(sectionLength, 0))}
						{remainder-- > 0 ? lineChar : ''}
					</Fragment>
				))}
				{lineChar}
			</>
		);
	}

	return '';
};

const requiredWidth = (
	top: BorderText | undefined,
	bottom: BorderText | undefined,
) => {
	let joinedTop = top || '';
	let joinedBottom = bottom || '';

	while (typeof joinedTop !== 'string') {
		joinedTop = joinedTop.join('-');
	}

	while (typeof joinedBottom !== 'string') {
		joinedBottom = joinedBottom.join('-');
	}

	return Math.max(joinedBottom.length, joinedTop.length) + 4;
};

const requiredHeight = (
	left: BorderText | undefined,
	right: BorderText | undefined,
) => {
	let joinedLeft = left || '';
	let joinedRight = right || '';

	while (typeof joinedLeft !== 'string') {
		joinedLeft = joinedLeft.join('-');
	}

	while (typeof joinedRight !== 'string') {
		joinedRight = joinedRight.join('-');
	}

	return Math.max(joinedRight.length, joinedLeft.length) + 4;
};
