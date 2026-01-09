import {inspect} from 'node:util';

export const printObject = (value: unknown, depth?: number | null) =>
	inspect(value, {
		depth: typeof depth === 'number' ? depth : null,
		maxArrayLength: null,
		maxStringLength: null,
		compact: false,
	});
