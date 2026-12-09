#!/usr/bin/env node
/**
 * Todontist MCP server (stdio): lets Claude list, add, change and complete your tasks through the
 * REST API. Configure with TODONTIST_URL, TODONTIST_TOKEN and, behind Cloudflare Access,
 * CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET. See README.md.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configFromEnv, createApi } from './api.js';
import { registerTools } from './tools.js';

const server = new McpServer({ name: 'todontist', version: '0.1.0' });
registerTools(server, createApi(configFromEnv(process.env)));
await server.connect(new StdioServerTransport());
