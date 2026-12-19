import http from 'node:http';

import app from './app.js';
import { closeDb, connectDb } from './config/db.js';
import { env } from './config/env.js';
import { initSocket } from './sockets/index.js';
import { logger } from './utils/logger.js';

async function start() {
  // Connect database
  await connectDb();

  // Create HTTP server
  const server = http.createServer(app);

  // Initialize Socket.IO for local server
  initSocket(server);

  // Start server
  server.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        environment: env.NODE_ENV,
        storage: env.STORAGE_DRIVER,
      },
      `Digimart API listening on http://localhost:${env.PORT}`,
    );
  });

  // Graceful shutdown
  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) return;

    shuttingDown = true;

    logger.info(
      { signal },
      'Shutting down Digimart API',
    );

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
}

start().catch((err) => {
  logger.error(
    { err },
    'Failed to start Digimart API',
  );

  process.exit(1);
});
