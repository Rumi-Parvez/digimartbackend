import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeDb, connectDb } from './config/db.js';
import { initSocket } from './sockets/index.js';
import { logger } from './utils/logger.js';

async function start() {
  await connectDb();
  const app = createApp();
  const server = http.createServer(app);
  initSocket(server);

  server.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, environment: env.NODE_ENV, storage: env.STORAGE_DRIVER },
      `PixelMart API listening on http://localhost:${env.PORT}`,
    );
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down PixelMart API');
    server.close(async () => {
      await closeDb().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  logger.error({ err: err.message }, 'Failed to start PixelMart API');
  // eslint-disable-next-line no-console
  console.error('Failed to start PixelMart API:', err.message);
  process.exit(1);
});
