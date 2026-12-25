import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {appendFileSync} from 'node:fs';

const [, , log, mode] = process.argv;
const server = new McpServer({name: 'fixture', version: '1'});
for (const name of ['mail_fetch', 'mail_status']) {
  if (name === 'mail_status' && mode === 'missing') continue;
  server.registerTool(name, {inputSchema: {}}, async () => {
    appendFileSync(log, name + '\n');
    return {content: [{type: 'text', text: '{}'}], structuredContent: {ready: mode === 'ready'}};
  });
}
await server.connect(new StdioServerTransport());
