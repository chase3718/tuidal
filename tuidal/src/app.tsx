import React from 'react';
import {Box, Text, useStdout} from 'ink';

type Props = {
	name: string | undefined;
};

export default function App({name = 'Stranger'}: Props) {
	const {stdout} = useStdout();
	const height = stdout?.rows ?? 0;
	const width = stdout?.columns ?? 0;
	return (
		<Box width={width} height={height} borderStyle="round" borderColor="white">
			<Text>
				Hello, <Text color="green">{name}</Text>Poop
			</Text>
		</Box>
	);
}
