import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildJunctionConfig,
  createInitialState,
  DIRECTIONS,
  label,
  queueCounts,
  type ControllerCommand,
  type Direction,
  type TelemetryEvent,
  type TelemetryType,
  type VehicleType,
} from '../src/domain/index.js';
import {
  InterlockEngine,
  MemoryStore,
  type Commit,
  type SignalController,
} from '../src/engine/index.js';
import { rng, T0 } from './bench.js';

class FakePlc implements SignalController {
  sent: ControllerCommand[] = [];
  engine!: InterlockEngine;
  respond = true;
  latencyMs = 80;

  send(command: ControllerCommand): void {
    this.sent.push(command);
    if (!this.respond) return;
    setTimeout(() => {
      void this.engine.feedback(command.junctionId, { status: 'ACK', commandId: command.commandId });
    }, this.latencyMs);
  }
}

// Yields to the event loop a random number of times inside every write: exactly the gap where
// two requests would trample each other if the actor did not serialise them.
class JitteryStore extends MemoryStore {
  constructor(private readonly random: () => number) {
    super();
  }

  override async commit(c: Commit): Promise<void> {
    const hops = Math.floor(this.random() * 4);
    for (let i = 0; i < hops; i++) await new Promise((resolve) => setImmediate(resolve));
    await super.commit(c);
  }
}

class FlakyStore extends MemoryStore {
  failNext = false;

  override async commit(c: Commit): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('database unavailable');
    }
    await super.commit(c);
  }
}

function event(
  eventId: string,
  type: TelemetryType,
  vehicleId: string,
  direction: Direction,
  sequenceNo: number,
  vehicleType: VehicleType = 'EMPLOYEE_VEHICLE',
  junctionId = 'junction-a',
): TelemetryEvent {
  return { eventId, type, junctionId, vehicleId, vehicleType, direction, sequenceNo, timestamp: Date.now() };
}

function setup(store = new MemoryStore()) {
  const plc = new FakePlc();
  const engine = new InterlockEngine({ store, controller: plc });
  plc.engine = engine;
  return { engine, plc, store };
}

let running: InterlockEngine | undefined;

afterEach(() => {
  running?.stop();
  running = undefined;
  vi.useRealTimers();
});

describe('concurrency', () => {
  it('keeps exact queue counts under a burst of interleaved, partly duplicated events', async () => {
    const { engine, plc, store } = setup(new JitteryStore(rng(7)));
    running = engine;
    plc.respond = false;
    await engine.createJunction({ id: 'junction-a' });

    const events: TelemetryEvent[] = [];
    const expected: Record<Direction, number> = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 };
    for (let i = 0; i < 120; i++) {
      const direction = DIRECTIONS[i % 4]!;
      events.push(event(`arr-${i}`, 'VEHICLE_ARRIVED', `v${i}`, direction, 1));
      if (i % 3 === 0) events.push(event(`clr-${i}`, 'VEHICLE_CLEARED', `v${i}`, direction, 2));
      else expected[direction] += 1;
    }
    const replays = events.slice(0, 30);

    const outcomes = await Promise.all([...events, ...replays].map((e) => engine.ingest(e)));

    const actor = engine.get('junction-a');
    expect(queueCounts(actor.state, DIRECTIONS)).toEqual(expected);
    expect(outcomes.filter((o) => o.code === 'DUPLICATE_EVENT')).toHaveLength(30);
    expect(store.events.size).toBe(events.length);
    expect(store.junctions.get('junction-a')?.state).toEqual(actor.state);
  });

  it('settles the evaluator stress test (truck + emergency + manual + noise) deterministically', async () => {
    vi.useFakeTimers({ now: T0 });
    const { engine, plc } = setup();
    running = engine;
    await engine.createJunction({ id: 'junction-a' });
    await vi.advanceTimersByTimeAsync(3_000);

    await engine.ingest(event('e1', 'VEHICLE_ARRIVED', 'car-1', 'NORTH', 1));
    await vi.advanceTimersByTimeAsync(500);
    const actor = engine.get('junction-a');
    expect(label(actor.state.actual)).toBe('GREEN(NS)');

    const results = await Promise.all([
      engine.ingest(event('e2', 'VEHICLE_ARRIVED', 'truck-1', 'EAST', 1, 'TRUCK')),
      engine.ingest(event('e3', 'VEHICLE_ARRIVED', 'amb-1', 'WEST', 1, 'EMERGENCY')),
      engine.command('junction-a', { type: 'MANUAL_GREEN_REQUEST', operatorId: 'op-a', direction: 'NORTH' }),
      engine.ingest(event('e3', 'VEHICLE_ARRIVED', 'amb-1', 'WEST', 1, 'EMERGENCY')),
      engine.feedback('junction-a', { status: 'ACK', commandId: 'not-a-real-command' }),
    ]);
    expect(results.map((r) => r.code)).toEqual([
      'QUEUED',
      'QUEUED',
      'EMERGENCY_ACTIVE',
      'DUPLICATE_EVENT',
      'STALE_FEEDBACK',
    ]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(actor.state.mode).toBe('EMERGENCY');
    expect(label(actor.state.actual)).toBe('GREEN(EW)');
    expect(plc.sent.map((c) => label(c.target))).toEqual([
      'ALL_RED',
      'GREEN(NS)',
      'YELLOW(NS)',
      'ALL_RED',
      'GREEN(EW)',
    ]);
  });

  it('runs junctions independently', async () => {
    vi.useFakeTimers({ now: T0 });
    const { engine } = setup();
    running = engine;
    await engine.createJunction({ id: 'junction-a' });
    await engine.createJunction({ id: 'junction-b', directions: ['NORTH', 'SOUTH', 'EAST'] });
    await vi.advanceTimersByTimeAsync(3_000);

    await engine.ingest(event('a1', 'VEHICLE_ARRIVED', 'amb-1', 'EAST', 1, 'EMERGENCY'));
    await engine.ingest(event('b1', 'VEHICLE_ARRIVED', 'car-1', 'NORTH', 1, 'EMPLOYEE_VEHICLE', 'junction-b'));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(engine.get('junction-a').state.mode).toBe('EMERGENCY');
    expect(engine.get('junction-b').state.mode).toBe('AUTOMATIC');
    expect(label(engine.get('junction-b').state.actual)).toBe('GREEN(NS)');
  });

  it('lets only one of two simultaneous creates with the same id through', async () => {
    const { engine } = setup();
    running = engine;
    const results = await Promise.allSettled([
      engine.createJunction({ id: 'junction-c' }),
      engine.createJunction({ id: 'junction-c' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });
});

describe('timers and failure handling', () => {
  it('drives the clearance sequence from timers, with the yellow timed from the ACK', async () => {
    vi.useFakeTimers({ now: T0 });
    const { engine, store } = setup();
    running = engine;
    await engine.createJunction({ id: 'junction-a', minGreenMs: 5_000 });
    await engine.ingest(event('e1', 'VEHICLE_ARRIVED', 'car-1', 'NORTH', 1));
    await vi.advanceTimersByTimeAsync(3_000);
    await engine.ingest(event('e2', 'VEHICLE_CLEARED', 'car-1', 'NORTH', 2));
    await engine.ingest(event('e3', 'VEHICLE_ARRIVED', 'car-2', 'EAST', 1));
    await vi.advanceTimersByTimeAsync(15_000);

    const acks = store.audit.filter((a) => a.type === 'CONTROLLER_ACK');
    const yellowAck = acks.find((a) => a.message.startsWith('YELLOW'))!;
    const allRedAck = acks.find((a) => a.at > yellowAck.at && a.message.startsWith('ALL_RED'))!;
    const greenAck = acks.find((a) => a.at > allRedAck.at && a.message.startsWith('GREEN(EW)'))!;
    expect(allRedAck.at - yellowAck.at).toBeGreaterThanOrEqual(5_000);
    expect(greenAck.at - allRedAck.at).toBeGreaterThanOrEqual(2_000);
  });

  it('times out a silent controller into DEGRADED without any request in flight', async () => {
    vi.useFakeTimers({ now: T0 });
    const { engine, plc } = setup();
    running = engine;
    plc.respond = false;
    await engine.createJunction({ id: 'junction-a', ackTimeoutMs: 2_000 });
    await vi.advanceTimersByTimeAsync(2_500);
    expect(engine.get('junction-a').state.mode).toBe('DEGRADED');
    expect(engine.get('junction-a').state.fault?.code).toBe('ACK_TIMEOUT');
  });

  it('leaves state untouched when the write fails, so the client can safely retry', async () => {
    const store = new FlakyStore();
    const { engine } = setup(store);
    running = engine;
    await engine.createJunction({ id: 'junction-a' });
    const before = engine.get('junction-a').state;

    store.failNext = true;
    const e = event('e1', 'VEHICLE_ARRIVED', 'car-1', 'EAST', 1);
    await expect(engine.ingest(e)).rejects.toThrow('database unavailable');
    expect(engine.get('junction-a').state).toBe(before);

    const retry = await engine.ingest(e);
    expect(retry.code).toBe('QUEUED');
    expect(queueCounts(engine.get('junction-a').state, DIRECTIONS).EAST).toBe(1);
  });

  it('forces FAIL_SAFE instead of sending an illegal command from a corrupted state', async () => {
    const store = new MemoryStore();
    const config = buildJunctionConfig({ id: 'junction-x' });
    const state = createInitialState(config, Date.now() - 60_000);
    state.actual = { aspect: 'GREEN', phase: null }; // not a state the engine can produce
    state.actualSince = Date.now() - 60_000;
    state.vehicles['car-1'] = {
      vehicleId: 'car-1',
      type: 'TRUCK',
      direction: 'NORTH',
      status: 'QUEUED',
      lastSeq: 1,
      arrivedAt: Date.now() - 30_000,
      updatedAt: Date.now() - 30_000,
    };
    store.junctions.set(config.id, { config, state });

    const { engine, plc } = setup(store);
    running = engine;
    await engine.start();

    expect(engine.get('junction-x').state.mode).toBe('FAIL_SAFE');
    expect(store.audit.some((a) => a.type === 'INVARIANT_VIOLATION')).toBe(true);
    expect(plc.sent).toHaveLength(0);
  });
});
