import { mkdirSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { createApp, VERSION } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
mkdirSync(config.DATA_DIR, { recursive: true });

const app = createApp(config);
const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.log(`todontist ${VERSION} listening on ${info.address}:${info.port} (auth: ${config.AUTH_MODE})`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
