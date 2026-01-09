import {useFocusManager, useInput} from 'ink';
import {useEffect, useRef} from 'react';
import {useSocket} from './contexts/socket.js';
import Auth from './components/auth/auth.js';
import BetterBox from './components/borderBox/betterBox.js';
import SearchBar from './components/search/searchBar.js';
import {TerminalSizeProvider, useTerminalSize} from './contexts/terminalSize.js';

const AppLayout = () => {
	const {focus} = useFocusManager();
	const {status, authState, sendLine} = useSocket();
	const {width, height} = useTerminalSize();
	const authRequestedRef = useRef(false);

	useInput((input, _key) => {
		if (input === '/') {
			focus('search');
		}
	});

	useEffect(() => {
		if (status !== 'connected') {
			authRequestedRef.current = false;
			return;
		}

		if (authState?.status === 'success' || authRequestedRef.current) {
			return;
		}

		authRequestedRef.current = true;
		sendLine('auth');
	}, [authState?.status, sendLine, status]);

	return (
		<BetterBox top="Tuidal" width={width} height={height}>
			{(authState?.status === 'login' && authState.loginUrl && (
				<Auth loginUrl={authState.loginUrl} />
			)) || <SearchBar />}
		</BetterBox>
	);
};

export default function App() {
	return (
		<TerminalSizeProvider>
			<AppLayout />
		</TerminalSizeProvider>
	);
}
