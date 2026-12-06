import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DIRECTIONS,
  label,
  queueCounts,
  type Direction,
  type TelemetryEvent,
  type VehicleType,
} from '../src/domain/index.js';
import { InterlockEngine, MemoryStore } from '../src/engine/index.js';
import { SimulatedPlc } from '../src/controller/simulated-plc.js';
import { T0 } from './bench.js';

interface Proc {
  engine: InterlockEngine;
  plc: SimulatedPlc;
}

const running: Proc[] = [];

// A fresh "process" over an existing store: new engine, new controller link, empty memory.
function boot(store: MemoryStore): Proc {
  const plc = new SimulatedPlc({ latencyMs: 100 });
  const engine = new InterlockEngine({ store, controller: plc });
  plc.connect((id, fb) => engine.feedback(id, fb));
  const proc = { engine, plc };
  running.push(proc);
  return proc;
}

// Hard kill: timers and in-memory state are gone, nothing gets a chance to flush.
function kill(p: Proc): void {
  p.engine.stop();
  p.plc.stop();
}

function arrival(eventId: string, vehicleId: string, direction: Direction, vehicleType: VehicleType = 'EMPLOYEE_VEHICLE'): TelemetryEvent {
  return {
    eventId,
    type: 'VEHICLE_ARRIVED',
    junctionId: 'junction-a',
    vehicleId,
    vehicleType,
    direction,
    sequenceNo: 1,
    timestamp: Date.now(),
  };
}

afterEach(() => {
  running.splice(0).forEach(kill);
  vi.useRealTimers();
});

async function greenNorthSouth(store: MemoryStore): Promise<Proc> {
  vi.useFakeTimers({ now: T0 });
  const first = boot(store);
  await first.engine.createJunction({ id: 'junction-a' });
  await vi.advanceTimersByTimeAsync(2_500);
  await first.engine.ingest(arrival('e1', 'car-1', 'NORTH'));
  await vi.advanceTimersByTimeAsync(300);
  expect(label(first.engine.get('junction-a').state.actual)).toBe('GREEN(NS)');
  return first;
}

describe('crash recovery', () => {
  it('killed with a command unconfirmed: resends the same command id and carries on', async () => {
    const store = new MemoryStore();
    const first = await greenNorthSouth(store);

    first.plc.configure('junction-a', { autoAck: false }); // controller goes quiet...
    await first.engine.ingest(arrival('e2', 'amb-1', 'EAST', 'EMERGENCY')); // ...as YELLOW(NS) is sent
    const inFlight = first.engine.get('junction-a').state.pending!;
    expect(label(inFlight.target)).toBe('YELLOW(NS)');
    kill(first);
    await vi.advanceTimersByTimeAsync(10_000);

    const second = boot(store);
    await second.engine.start();
    const j = second.engine.get('junction-a');
    expect(j.state.mode).toBe('EMERGENCY');
    expect(queueCounts(j.state, DIRECTIONS)).toMatchObject({ NORTH: 1, EAST: 1 });
    const resend = store.audit.find((a) => a.type === 'SIGNAL_COMMANDED' && a.data.reason === 'resend');
    expect(resend?.data.commandId).toBe(inFlight.id);

    await vi.advanceTimersByTimeAsync(200);
    expect(label(j.state.actual)).toBe('YELLOW(NS)');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(label(j.state.actual)).toBe('GREEN(EW)');
  });

  it('killed mid-yellow: the yellow is never shortened, the cycle resumes from the stored deadline', async () => {
    const store = new MemoryStore();
    const first = await greenNorthSouth(store);
    await first.engine.ingest(arrival('e2', 'amb-1', 'WEST', 'EMERGENCY'));
    await vi.advanceTimersByTimeAsync(1_000); // yellow confirmed, 4 s of it left
    expect(label(first.engine.get('junction-a').state.actual)).toBe('YELLOW(NS)');
    kill(first);

    await vi.advanceTimersByTimeAsync(1_500); // short outage: yellow still has time to run
    const second = boot(store);
    await second.engine.start();
    await vi.advanceTimersByTimeAsync(10_000);

    const acks = store.audit.filter((a) => a.type === 'CONTROLLER_ACK' && typeof a.data.commandId === 'string');
    const yellow = acks.find((a) => a.message.startsWith('YELLOW(NS)'))!;
    const allRed = acks.find((a) => a.at > yellow.at && a.message.startsWith('ALL_RED'))!;
    const green = acks.find((a) => a.at > allRed.at && a.message.startsWith('GREEN(EW)'))!;
    expect(allRed.at - yellow.at).toBeGreaterThanOrEqual(5_000);
    expect(green.at - allRed.at).toBeGreaterThanOrEqual(2_000);
  });

  it('keeps queues, mode, audit log and processed event ids across the restart', async () => {
    const store = new MemoryStore();
    const first = await greenNorthSouth(store);
    await first.engine.command('junction-a', { type: 'MANUAL_GREEN_REQUEST', operatorId: 'op-1', direction: 'NORTH', durationMs: 120_000 });
    await first.engine.ingest(arrival('e2', 'tr-1', 'EAST', 'TRUCK'));
    const auditBefore = store.audit.length;
    const versionBefore = first.engine.get('junction-a').state.version;
    kill(first);

    const second = boot(store);
    await second.engine.start();
    const j = second.engine.get('junction-a');
    expect(j.state.mode).toBe('MANUAL');
    expect(j.state.manual?.operatorId).toBe('op-1');
    expect(queueCounts(j.state, DIRECTIONS)).toMatchObject({ NORTH: 1, EAST: 1 });
    expect(j.state.version).toBeGreaterThan(versionBefore);
    expect(store.audit.length).toBeGreaterThan(auditBefore);
    expect(store.audit.find((a) => a.type === 'ENGINE_RESTARTED')).toBeDefined();

    // a client retrying an event it sent before the crash is still recognised
    const replay = await second.engine.ingest(arrival('e2', 'tr-1', 'EAST', 'TRUCK'));
    expect(replay.code).toBe('DUPLICATE_EVENT');
  });

  it('asks the controller for a status report after restarting', async () => {
    const store = new MemoryStore();
    const first = await greenNorthSouth(store);
    kill(first);

    const second = boot(store);
    const spy = vi.spyOn(second.plc, 'requestStatus');
    await second.engine.start();
    expect(spy).toHaveBeenCalledWith('junction-a');
  });
});
