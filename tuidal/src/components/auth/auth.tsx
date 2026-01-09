import {Text, useInput} from 'ink';
import open from 'open';
import {useState} from 'react';

export default function Auth({loginUrl}: {loginUrl: string}) {
	const [browserOpen, setBrowserOpen] = useState(false);

	useInput((_input, key) => {
		if (!key.return) {
			return;
		}

		setBrowserOpen(true);
		void open(loginUrl, {wait: false});
	});

	return (
		<Text>
			Press Enter to Login. {browserOpen && 'Open your browser to login.'}
		</Text>
	);
}
