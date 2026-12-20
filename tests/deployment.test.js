import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;

before(async () => {
  const helpers = await import('./helpers/api.js');
  boot = await helpers.bootstrap();
});

after(async () => {
  await boot.dbMod.closeDb();
});

test('deployment: src/server.js exports the Express app and never opens a listener on import', async () => {
  const server = await import('../src/server.js');
  assert.equal(typeof server.default, 'function');
  assert.equal(server.default, server.app);
  assert.equal(typeof server.start, 'function');
  // A started HTTP server would expose `.listening === true`; the exported app must not.
  assert.notEqual(server.default.listening, true);
});

test('deployment: health check responds without touching MongoDB unless ?db=1 is requested', async () => {
  const res = await request(boot.app).get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'ok');
  assert.equal(res.body.data.database.status, 'not_checked');
  assert.equal(typeof res.body.data.vercel, 'boolean');

  const withDb = await request(boot.app).get('/health?db=1');
  assert.equal(withDb.status, 200);
  assert.equal(withDb.body.data.status, 'ok');
  assert.equal(withDb.body.data.database.status, 'up');
});

test('deployment: the MongoDB client is reused across invocations', async () => {
  const dbMod = await import('../src/config/db.js');
  const first = await dbMod.connectDb();
  const second = await dbMod.connectDb();
  assert.equal(first, second);
  assert.equal(dbMod.getDb(), first);
});

test('deployment: conflicting existing indexes never break startup', async () => {
  const db = boot.db;
  // Same index name, different definition -> MongoDB raises IndexOptionsConflict (86).
  await db.collection('product').dropIndex('slug_unique');
  await db.collection('product').createIndex({ slug: 1 }, { name: 'slug_unique' });

  const created = await boot.dbMod.createIndexes(db);
  assert.ok(Array.isArray(created));
  assert.equal(created.includes('product:slug_unique'), false);

  // Restore the canonical unique index for any later assertion in this process.
  await db.collection('product').dropIndex('slug_unique');
  await boot.dbMod.createIndexes(db);
});

test('deployment: database connectivity failures map to 503 instead of a bare 500', async () => {
  const { errorHandler } = await import('../src/middleware/errorHandler.js');

  const cases = [
    Object.assign(new Error('connect ECONNREFUSED'), { name: 'MongoServerSelectionError' }),
    Object.assign(new Error('topology closed'), { name: 'MongoTopologyClosedError' }),
    Object.assign(new Error('network'), { code: 'ETIMEDOUT' }),
  ];

  for (const err of cases) {
    let status;
    let body;
    const res = {
      headersSent: false,
      status(code) {
        status = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    errorHandler(err, { method: 'GET', originalUrl: '/api/v1/products' }, res, () => {});
    assert.equal(status, 503, `${err.name || err.code} must map to 503`);
    assert.equal(body.code, 'DATABASE_UNAVAILABLE');
    assert.equal(body.success, false);
  }
});

test('deployment: CORS preflight, JSON 404s and API version prefix behave on serverless', async () => {
  const preflight = await request(boot.app)
    .options('/api/v1/products')
    .set('Origin', 'http://localhost:3000')
    .set('Access-Control-Request-Method', 'GET');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], 'http://localhost:3000');

  const anyLocalPort = await request(boot.app)
    .get('/api/v1/categories')
    .set('Origin', 'http://localhost:4321');
  assert.equal(anyLocalPort.status, 200);
  assert.equal(anyLocalPort.headers['access-control-allow-origin'], 'http://localhost:4321');

  const loopbackIp = await request(boot.app)
    .get('/api/v1/categories')
    .set('Origin', 'http://127.0.0.1:3001');
  assert.equal(loopbackIp.status, 200);
  assert.equal(loopbackIp.headers['access-control-allow-origin'], 'http://127.0.0.1:3001');

  const missing = await request(boot.app).get('/api/v1/not-a-real-route');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.success, false);
  assert.equal(missing.body.code, 'ROUTE_NOT_FOUND');
  assert.match(missing.headers['content-type'], /application\/json/);

  const lazy = await request(boot.app).get('/api/v1/categories');
  assert.equal(lazy.status, 200);
  assert.ok(Array.isArray(lazy.body.data.categories));
});

test('deployment: env values are normalised (no trailing slashes, localhost always allowed)', async () => {
  const { env } = await import('../src/config/env.js');
  assert.ok(env.API_PUBLIC_URL.startsWith('http'));
  assert.equal(env.API_PUBLIC_URL.endsWith('/'), false);
  assert.equal(env.BETTER_AUTH_URL.endsWith('/'), false);
  assert.ok(env.CORS_ORIGINS.includes('http://localhost:3000'));
  assert.ok(env.CORS_ORIGINS.every((origin) => !origin.endsWith('/')));
});
