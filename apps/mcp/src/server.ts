/** The MCP server both entry points run (stdio and HTTP). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { createApi } from './api.js';
import { registerTools } from './tools.js';

export const VERSION = '0.3.0';

export function createMcpServer(call: ReturnType<typeof createApi>): McpServer {
  const server = new McpServer({ name: 'todontist', version: VERSION });
  registerTools(server, call);
  return server;
}
