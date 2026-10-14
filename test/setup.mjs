import {fileURLToPath} from 'node:url';
// Explicit synthetic configuration; no credentials and no live destinations.
process.env.MAIL_MCP_CONFIG=fileURLToPath(new URL('./fixtures/runtime-config.json',import.meta.url));
