import { readFileSync } from 'node:fs';

// dist/cli.js and server/*.ts both sit one level below the package root.
export const version: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
