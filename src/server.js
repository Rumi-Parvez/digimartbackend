import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import app from './app.js';
import { closeDb, connectDb } from './config/db.js';
import { env } from './config/env.js';
import { initSocket } from './sockets/index.js';
import { logger } from './utils/logger.js';

/**
 * Entry file.
 *
 * - Vercel (Express backend framework) imports this module and serves the default
 *   export as one Function. Nothing listens on a port, no Socket.IO server is started.
 * - `npm start` / `npm run dev` execute this file directly, which boots the long-running
 *   HTTP server, attaches Socket.IO and registers graceful shutdown handlers.
 *
 * Keeping both modes in one file guarantees the deployment never accidentally starts a
 * listener (or waits for Socket.IO) during a cold start.
 */


const thisFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';

const isDirectRun = Boolean(invokedFile) && (
  process.platform === 'win32'
    ? invokedFile.toLowerCase() === thisFile.toLowerCase()
    : invokedFile === thisFile
);

export async function start() {
  await connectDb();

  const server = http.createServer(app);

  // Socket.IO needs a persistent HTTP server. Vercel Functions do not support that,
  // so realtime pushes are only enabled for the long-running local/server deployment.
  if (env.IS_VERCEL) {
    logger.warn('Socket.IO is disabled on Vercel serverless; notifications stay available over REST.');
  } else {
    await initSocket(server);
  }

  // Wait for a successful bind so port conflicts fail loudly instead of leaving a
  // half-started server process behind.
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(env.PORT, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });

  logger.info(
    {
      port: env.PORT,
      environment: env.NODE_ENV,
      storage: env.STORAGE_DRIVER,
      sockets: !env.IS_VERCEL,
    },
    `Digimart API listening on http://localhost:${env.PORT}`,
  );

  server.on('error', (err) => {
    logger.error({ err: err.message }, 'HTTP server error');
  });

  // Graceful shutdown
  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) return;

    shuttingDown = true;

    logger.info({ signal }, 'Shutting down Digimart API');

    server.close(async () => {
      await closeDb().catch(() => {});
      process.exit(0);
    });

    setTimeout(() => {
      process.exit(1);
    }, 10000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    logger.error(
      { err: reason instanceof Error ? reason.message : String(reason) },
      'Unhandled promise rejection',
    );
  });

  process.on('uncaughtException', (err) => {
    logger.error({ err: err.message, stack: err.stack }, 'Uncaught exception');
  });

  return server;
}

if (isDirectRun) {
  start().catch((err) => {
    logger.error(
      { err: err.message, name: err.name },
      'Failed to start Digimart API',
    );

    process.exit(1);
  });
}


export { app };
export default app;