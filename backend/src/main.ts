import type { Pool } from 'mysql2/promise';
import { createApp } from './api/app.js';
import { MemoryStore } from './engine/index.js';
import { envFlag, loadEnv } from './env.js';
import { createPool, migrate, MysqlStore } from './persistence/index.js';
import { createRuntime } from './runtime.js';

loadEnv();

const port = Number(process.env.PORT ?? 8080);
const log = (err: unknown) => console.error(err);

let pool: Pool | undefined;
let store;
if (process.env.DATABASE_URL) {
  pool = createPool({ url: process.env.DATABASE_URL, ssl: envFlag('DB_SSL') });
  if (envFlag('MIGRATE_ON_BOOT') !== false) {
    const applied = await migrate(pool);
    if (applied.length > 0) console.log(`applied migrations: ${applied.join(', ')}`);
  }
  store = new MysqlStore(pool);
} else {
  console.warn('DATABASE_URL is not set: using the in-memory store, nothing survives a restart');
  store = new MemoryStore();
}

const runtime = createRuntime({
  store,
  storeKind: pool ? 'mysql' : 'memory',
  plcLatencyMs: process.env.PLC_LATENCY_MS ? Number(process.env.PLC_LATENCY_MS) : undefined,
  log,
});
await runtime.engine.start();

// A fresh database starts with Junction A; B-D are created from the console or the API.
if (runtime.engine.list().length === 0 && envFlag('SEED_JUNCTION_A') !== false) {
  await runtime.engine.createJunction({ id: 'junction-a', name: 'Junction A' });
}

// Browsers send the origin without a trailing slash, so one pasted from the address bar would never match.
const corsOrigins = process.env.CORS_ORIGIN?.split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
const app = createApp(runtime, { corsOrigins, log });
const server = app.listen(port, () => {
  const count = runtime.engine.list().length;
  console.log(`interlock api listening on :${port} (${runtime.storeKind} store, ${count} junction${count === 1 ? '' : 's'})`);
});

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, shutting down`);
  runtime.stop();
  server.close();
  await pool?.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
