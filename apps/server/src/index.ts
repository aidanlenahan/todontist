import { log } from './log.js';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp, VERSION } from './app.js';
import { loadConfig } from './config.js';
import { startBackupScheduler } from './db/backups.js';
import { pruneSyncBookkeeping } from './sync/engine.js';

const config = loadConfig();
mkdirSync(config.DATA_DIR, { recursive: true });

const app = createApp(config);
pruneSyncBookkeeping(app.db);
const prune = setInterval(() => pruneSyncBookkeeping(app.db), 86_400_000);
prune.unref();
const stopBackups = startBackupScheduler(app.db, path.join(config.DATA_DIR, 'backups'), (e) =>
  log.error({ err: e }, 'backup failed'),
);

const stopNotifier = app.notifier.start();

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  log.info({ version: VERSION, address: info.address, port: info.port, auth: config.AUTH_MODE }, 'listening');
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopBackups();
    stopNotifier();
    server.close(() => {
      app.db.close();
      process.exit(0);
    });
  });
}
