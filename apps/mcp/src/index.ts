#!/usr/bin/env node
/**
 * Todontist MCP server (stdio): lets Claude list, add, change and complete your tasks through the
 * REST API. Configure with TODONTIST_URL, TODONTIST_TOKEN and, behind Cloudflare Access,
 * CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET. See README.md.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configFromEnv, createApi } from './api.js';
import { createMcpServer } from './server.js';

const server = createMcpServer(createApi(configFromEnv(process.env)));
await server.connect(new StdioServerTransport());
