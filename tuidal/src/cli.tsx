#!/usr/bin/env node
import {render} from 'ink';
import App from './app.js';
import {SocketProvider} from './contexts/socket.js';

const {waitUntilExit} = render(
	<SocketProvider>
		<App />
	</SocketProvider>,
);
waitUntilExit();
