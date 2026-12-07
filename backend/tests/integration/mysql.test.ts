import mysql, { type Pool } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DIRECTIONS, label, queueCounts, type TelemetryEvent } from '../../src/domain/index.js';
import { InterlockEngine } from '../../src/engine/index.js';
import { SimulatedPlc } from '../../src/controller/simulated-plc.js';
import { loadEnv } from '../../src/env.js';
import { connectionOptions, createPool, migrate, MysqlStore } from '../../src/persistence/index.js';
import { storeContract } from '../store-contract.js';

// Runs only when TEST_DATABASE_URL points at a disposable database (it is wiped).
// It can be set in the shell or in backend/.env.
loadEnv();
const url = process.env.TEST_DATABASE_URL;

// Wiping the database the API itself uses would destroy real data, so refuse outright.
function sameDatabase(a: string, b: string): boolean {
  const x = connectionOptions({ url: a });
  const y = connectionOptions({ url: b });
  return x.host === y.host && x.port === y.port && x.database === y.database;
}
if (url && process.env.DATABASE_URL && sameDatabase(url, process.env.DATABASE_URL)) {
  throw new Error('TEST_DATABASE_URL points at the same database as DATABASE_URL; the tests would wipe it. Use a separate database such as interlock_test.');
}

// A cloud database in another region makes each transaction take a second or more,
// so these tests get far more time than the in-memory ones.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

async function ensureDatabase(dbUrl: string): Promise<void> {
  const { database, ...server } = connectionOptions({ url: dbUrl });
  if (!database || !/^\w+$/.test(database)) throw new Error('TEST_DATABASE_URL needs a plain database name');
  const conn = await mysql.createConnection(server);
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
  await conn.end();
}

async function wipe(pool: Pool): Promise<void> {
  for (const table of ['audit_log', 'processed_events', 'junction_state', 'junctions']) {
    await pool.query(`DELETE FROM ${table}`);
  }
}

describe.skipIf(!url)('MySQL persistence', () => {
  let pool: Pool;

  beforeAll(async () => {
    await ensureDatabase(url!);
    pool = createPool({ url: url! });
    await migrate(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  describe('store contract', () => {
    storeContract(async () => {
      await wipe(pool);
      return new MysqlStore(pool);
    });
  });

  it('migrations can be run again safely', async () => {
    expect(await migrate(pool)).toEqual([]);
  });

  it('refuses a negative queue count at the column level', async () => {
    await wipe(pool);
    const store = new MysqlStore(pool);
    const engine = new InterlockEngine({ store, controller: { send() {} } });
    await engine.createJunction({ id: 'junction-q' });
    engine.stop();
    await expect(pool.query("UPDATE junction_state SET queue_east = -1 WHERE junction_id = 'junction-q'")).rejects.toThrow();
  });

  it('a hard kill mid-transition loses nothing and the cycle resumes legally', async () => {
    await wipe(pool);
    const event = (eventId: string, vehicleId: string, direction: 'NORTH' | 'EAST', vehicleType: 'EMPLOYEE_VEHICLE' | 'EMERGENCY'): TelemetryEvent => ({
      eventId,
      type: 'VEHICLE_ARRIVED',
      junctionId: 'junction-a',
      vehicleId,
      vehicleType,
      direction,
      sequenceNo: 1,
      timestamp: Date.now(),
    });
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    // Wait for a state instead of a fixed time: with a distant database every commit is slow.
    const settle = async (ok: () => boolean, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs;
      while (!ok() && Date.now() < deadline) await sleep(50);
    };

    // process 1
    const plc1 = new SimulatedPlc({ latencyMs: 50 });
    const engine1 = new InterlockEngine({ store: new MysqlStore(pool), controller: plc1 });
    plc1.connect((id, fb) => engine1.feedback(id, fb));
    await engine1.createJunction({ id: 'junction-a' });
    await engine1.ingest(event('m1', 'car-1', 'NORTH', 'EMPLOYEE_VEHICLE'));
    // the resync to ALL_RED and its 2 s hold run first, then NS is served
    await settle(() => label(engine1.get('junction-a').state.actual) === 'GREEN(NS)', 20_000);
    expect(label(engine1.get('junction-a').state.actual)).toBe('GREEN(NS)');

    plc1.configure('junction-a', { autoAck: false });
    await engine1.ingest(event('m2', 'amb-1', 'EAST', 'EMERGENCY'));
    const inFlight = engine1.get('junction-a').state.pending!;
    engine1.stop(); // kill -9: nothing else runs
    plc1.stop();

    // process 2, fresh connection pool
    const pool2 = createPool({ url: url! });
    try {
      const store2 = new MysqlStore(pool2);
      const plc2 = new SimulatedPlc({ latencyMs: 50 });
      const engine2 = new InterlockEngine({ store: store2, controller: plc2 });
      plc2.connect((id, fb) => engine2.feedback(id, fb));
      await engine2.start();

      const j = engine2.get('junction-a');
      expect(j.state.mode).toBe('EMERGENCY');
      expect(queueCounts(j.state, DIRECTIONS)).toMatchObject({ NORTH: 1, EAST: 1 });

      // the resent YELLOW(NS) runs its 5 s, then ALL_RED its 2 s, then the emergency gets EW
      await settle(() => label(engine2.get('junction-a').state.actual) === 'GREEN(EW)', 30_000);
      expect(label(j.state.actual)).toBe('GREEN(EW)');
      engine2.stop();
      plc2.stop();

      const history = await store2.history('junction-a', { types: ['ENGINE_RESTARTED', 'SIGNAL_COMMANDED'], limit: 20 });
      expect(history.some((h) => h.type === 'ENGINE_RESTARTED')).toBe(true);
      expect(history.find((h) => h.data.reason === 'resend')?.data.commandId).toBe(inFlight.id);
      expect(await store2.hasEvent('m2')).toBe(true);
    } finally {
      await pool2.end();
    }
  }, 90_000);
});
