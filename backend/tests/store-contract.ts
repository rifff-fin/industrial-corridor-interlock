import { beforeEach, expect, it } from 'vitest';
import {
  buildJunctionConfig,
  createInitialState,
  type AuditRecord,
  type AuditType,
  type JunctionState,
} from '../src/domain/index.js';
import {
  DuplicateEventError,
  JunctionExistsError,
  VersionConflictError,
  type AuditReader,
  type JunctionStore,
} from '../src/engine/index.js';
import { T0 } from './bench.js';

type Store = JunctionStore & AuditReader;

const configA = buildJunctionConfig({ id: 'junction-a', name: 'Junction A' });
const configB = buildJunctionConfig({ id: 'junction-b', directions: ['NORTH', 'SOUTH', 'EAST'] });

function record(type: AuditType, patch: Partial<AuditRecord> = {}): AuditRecord {
  return {
    junctionId: 'junction-a',
    at: T0,
    type,
    mode: 'AUTOMATIC',
    direction: null,
    phase: null,
    message: type,
    data: {},
    ...patch,
  };
}

function bump(state: JunctionState, patch: Partial<JunctionState> = {}): JunctionState {
  return { ...structuredClone(state), ...patch, version: state.version + 1 };
}

// The behaviour every JunctionStore must have. Runs against MemoryStore always and MySQL when available.
export function storeContract(makeStore: () => Promise<Store>): void {
  let store: Store;
  beforeEach(async () => {
    store = await makeStore();
  });

  it('round-trips config and state exactly', async () => {
    const state = createInitialState(configA, T0);
    state.vehicles['tr-1'] = {
      vehicleId: 'tr-1',
      type: 'TRUCK',
      direction: 'EAST',
      status: 'QUEUED',
      lastSeq: 4,
      arrivedAt: T0 + 1,
      updatedAt: T0 + 1,
    };
    state.pending = { id: 'junction-a-1', target: { aspect: 'ALL_RED', phase: null }, issuedAt: T0, deadline: T0 + 3_000 };
    await store.create(configA, state, [record('JUNCTION_CREATED')]);

    expect(await store.loadAll()).toEqual([{ config: configA, state }]);
  });

  it('refuses a second junction with the same id', async () => {
    await store.create(configA, createInitialState(configA, T0), []);
    await expect(store.create(configA, createInitialState(configA, T0), [])).rejects.toBeInstanceOf(JunctionExistsError);
  });

  it('commits state, audit rows and the event id together', async () => {
    const s0 = createInitialState(configA, T0);
    await store.create(configA, s0, []);
    const s1 = bump(s0, { mode: 'MANUAL' });
    await store.commit({ junctionId: 'junction-a', expectedVersion: 0, state: s1, audit: [record('MANUAL_ACCEPTED')], eventId: 'evt-1' });

    expect((await store.loadAll())[0]?.state).toEqual(s1);
    expect(await store.hasEvent('evt-1')).toBe(true);
    expect(await store.hasEvent('evt-2')).toBe(false);
    expect(await store.history('junction-a')).toHaveLength(1);
  });

  it('rejects a commit made against a stale version and keeps what was there', async () => {
    const s0 = createInitialState(configA, T0);
    await store.create(configA, s0, []);
    const winner = bump(s0, { mode: 'MANUAL' });
    const loser = bump(s0, { mode: 'EMERGENCY' });
    await store.commit({ junctionId: 'junction-a', expectedVersion: 0, state: winner, audit: [record('MANUAL_ACCEPTED')] });

    await expect(
      store.commit({ junctionId: 'junction-a', expectedVersion: 0, state: loser, audit: [record('MODE_CHANGED')] }),
    ).rejects.toBeInstanceOf(VersionConflictError);
    expect((await store.loadAll())[0]?.state.mode).toBe('MANUAL');
    expect(await store.history('junction-a')).toHaveLength(1);
  });

  it('rejects a reused event id and persists nothing from that commit', async () => {
    const s0 = createInitialState(configA, T0);
    await store.create(configA, s0, []);
    const s1 = bump(s0);
    await store.commit({ junctionId: 'junction-a', expectedVersion: 0, state: s1, audit: [record('VEHICLE_ARRIVED')], eventId: 'evt-1' });

    await expect(
      store.commit({ junctionId: 'junction-a', expectedVersion: 1, state: bump(s1), audit: [record('VEHICLE_ARRIVED')], eventId: 'evt-1' }),
    ).rejects.toBeInstanceOf(DuplicateEventError);
    expect((await store.loadAll())[0]?.state.version).toBe(1);
    expect(await store.history('junction-a')).toHaveLength(1);
  });

  it('treats event ids as unique across junctions', async () => {
    const a = createInitialState(configA, T0);
    const b = createInitialState(configB, T0);
    await store.create(configA, a, []);
    await store.create(configB, b, []);
    await store.commit({ junctionId: 'junction-a', expectedVersion: 0, state: bump(a), audit: [], eventId: 'evt-x' });
    await expect(
      store.commit({ junctionId: 'junction-b', expectedVersion: 0, state: bump(b), audit: [], eventId: 'evt-x' }),
    ).rejects.toBeInstanceOf(DuplicateEventError);
  });

  it('returns history newest first, filtered by type, mode, direction, time and cursor', async () => {
    await store.create(configA, createInitialState(configA, T0), []);
    await store.create(configB, createInitialState(configB, T0), []);
    await store.appendAudit([
      record('VEHICLE_ARRIVED', { at: T0 + 1, message: 'r1', direction: 'NORTH', phase: 'NS' }),
      record('SIGNAL_COMMANDED', { at: T0 + 2, message: 'r2', phase: 'NS' }),
      record('VEHICLE_ARRIVED', { at: T0 + 3, message: 'r3', mode: 'EMERGENCY', direction: 'EAST', phase: 'EW' }),
      record('MODE_CHANGED', { at: T0 + 4, message: 'r4', mode: 'EMERGENCY', data: { from: 'AUTOMATIC' } }),
      record('SIGNAL_COMMANDED', { at: T0 + 5, message: 'r5', mode: 'EMERGENCY', phase: 'EW' }),
      record('VEHICLE_ARRIVED', { junctionId: 'junction-b', at: T0 + 6, message: 'other junction' }),
    ]);
    const messages = async (filter = {}) => (await store.history('junction-a', filter)).map((r) => r.message);

    expect(await messages()).toEqual(['r5', 'r4', 'r3', 'r2', 'r1']);
    expect(await messages({ types: ['VEHICLE_ARRIVED'] })).toEqual(['r3', 'r1']);
    expect(await messages({ types: ['VEHICLE_ARRIVED', 'MODE_CHANGED'] })).toEqual(['r4', 'r3', 'r1']);
    expect(await messages({ mode: 'EMERGENCY' })).toEqual(['r5', 'r4', 'r3']);
    expect(await messages({ direction: 'NORTH' })).toEqual(['r2', 'r1']);
    expect(await messages({ direction: 'EAST' })).toEqual(['r5', 'r3']);
    expect(await messages({ since: T0 + 2, until: T0 + 4 })).toEqual(['r4', 'r3', 'r2']);
    expect(await messages({ limit: 2 })).toEqual(['r5', 'r4']);

    const [, r4] = await store.history('junction-a', { limit: 2 });
    expect(await messages({ beforeId: r4!.id })).toEqual(['r3', 'r2', 'r1']);
    expect((await store.history('junction-a', { types: ['MODE_CHANGED'] }))[0]?.data).toEqual({ from: 'AUTOMATIC' });
  });
}
