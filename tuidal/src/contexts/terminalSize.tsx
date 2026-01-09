import {useEffect, useState, type ReactNode, createContext, useContext} from 'react';
import {useStdout} from 'ink';

type TerminalSize = {
	width: number;
	height: number;
};

const TerminalSizeContext = createContext<TerminalSize>({
	width: 0,
	height: 0,
});

export const TerminalSizeProvider = ({children}: {children: ReactNode}) => {
	const {stdout} = useStdout();
	const [size, setSize] = useState<TerminalSize>({
		width: stdout?.columns ?? 0,
		height: stdout?.rows ?? 0,
	});

	useEffect(() => {
		if (!stdout) {
			return;
		}

		const update = () => {
			setSize({width: stdout.columns, height: stdout.rows});
		};

		update();
		stdout.on('resize', update);
		return () => {
			stdout.off('resize', update);
		};
	}, [stdout]);

	return (
		<TerminalSizeContext.Provider value={size}>
			{children}
		</TerminalSizeContext.Provider>
	);
};

export const useTerminalSize = () => useContext(TerminalSizeContext);
