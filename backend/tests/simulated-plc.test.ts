import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomainError, label, type Direction, type JunctionConfigInput, type VehicleType } from '../src/domain/index.js';
import { InterlockEngine, MemoryStore } from '../src/engine/index.js';
import { SimulatedPlc } from '../src/controller/simulated-plc.js';
import { T0 } from './bench.js';

let stopAll: (() => void) | undefined;

afterEach(() => {
  stopAll?.();
  stopAll = undefined;
  vi.useRealTimers();
});

async function rig(config: Partial<JunctionConfigInput> = {}) {
  vi.useFakeTimers({ now: T0 });
  const store = new MemoryStore();
  const plc = new SimulatedPlc({ latencyMs: 100 });
  const engine = new InterlockEngine({ store, controller: plc });
  plc.connect((id, fb) => engine.feedback(id, fb));
  stopAll = () => {
    engine.stop();
    plc.stop();
  };
  await engine.createJunction({ id: 'junction-a', ...config });
  await vi.advanceTimersByTimeAsync(2_500);

  let n = 0;
  const arrive = (vehicleId: string, direction: Direction, vehicleType: VehicleType = 'EMPLOYEE_VEHICLE') =>
    engine.ingest({
      eventId: `e${++n}`,
      type: 'VEHICLE_ARRIVED',
      junctionId: 'junction-a',
      vehicleId,
      vehicleType,
      direction,
      sequenceNo: 1,
      timestamp: Date.now(),
    });
  const clear = (vehicleId: string, direction: Direction) =>
    engine.ingest({
      eventId: `e${++n}`,
      type: 'VEHICLE_CLEARED',
      junctionId: 'junction-a',
      vehicleId,
      vehicleType: 'EMPLOYEE_VEHICLE',
      direction,
      sequenceNo: 2,
      timestamp: Date.now(),
    });
  const junction = () => engine.get('junction-a').state;
  return { engine, plc, store, arrive, clear, junction, advance: vi.advanceTimersByTimeAsync };
}

describe('simulated PLC', () => {
  it('executes and ACKs commands, reporting the lamps it now shows', async () => {
    const { plc, arrive, junction, advance } = await rig();
    expect(plc.status('junction-a').shown).toEqual({ NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' });

    await arrive('car-1', 'NORTH');
    await advance(300);
    expect(plc.status('junction-a').shown).toEqual({ NORTH: 'GREEN', SOUTH: 'GREEN', EAST: 'RED', WEST: 'RED' });
    expect(label(junction().actual)).toBe('GREEN(NS)');
    expect(junction().mode).toBe('AUTOMATIC');
  });

  it('applies an injected NACK to the next command and the junction goes DEGRADED', async () => {
    const { plc, arrive, clear, junction, advance } = await rig({ minGreenMs: 5_000 });
    await arrive('car-1', 'NORTH');
    await advance(300);

    expect(plc.inject('junction-a', { status: 'NACK' }).delivery).toBe('NEXT_COMMAND');
    await clear('car-1', 'NORTH');
    await arrive('car-2', 'EAST');
    await advance(6_000);

    expect(junction().mode).toBe('DEGRADED');
    expect(junction().fault?.code).toBe('COMMAND_REJECTED');
    await advance(10_000); // wind-down retries YELLOW, the controller accepts it this time
    expect(label(junction().actual)).toBe('ALL_RED');
    expect(junction().mode).toBe('DEGRADED');
  });

  it('delayed ACK past the timeout: DEGRADED, then the late ACK restores the picture', async () => {
    const { engine, plc, arrive, junction, advance } = await rig({ ackTimeoutMs: 3_000 });
    plc.inject('junction-a', { status: 'ACK', delayMs: 5_000 });
    await arrive('car-1', 'NORTH');

    await advance(3_100);
    expect(junction().mode).toBe('DEGRADED');
    expect(junction().actual).toBeNull();

    await advance(1_950); // late ACK lands (and the wind-down YELLOW is sent, not yet confirmed)
    expect(label(junction().actual)).toBe('GREEN(NS)');
    expect(junction().pending?.target).toEqual({ aspect: 'YELLOW', phase: 'NS' });
    await advance(10_000); // wound down safely
    expect(label(junction().actual)).toBe('ALL_RED');

    await engine.command('junction-a', { type: 'RETURN_TO_AUTOMATIC', operatorId: 'op-1' });
    await advance(3_000);
    expect(junction().mode).toBe('AUTOMATIC');
    expect(label(junction().actual)).toBe('GREEN(NS)');
  });

  it('OFFLINE drops to FAIL_SAFE; coming back reports all-red and recovery needs no resync', async () => {
    const { engine, plc, arrive, junction, advance } = await rig();
    await arrive('car-1', 'NORTH');
    await advance(300);

    plc.inject('junction-a', { status: 'OFFLINE' });
    await advance(10);
    expect(junction().mode).toBe('FAIL_SAFE');
    expect(plc.status('junction-a').shown).toEqual({ NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' });

    expect(() => plc.inject('junction-a', { status: 'NACK' })).toThrow(DomainError);
    plc.inject('junction-a', { status: 'ACK' });
    await advance(10);
    expect(junction().controller).toBe('ONLINE');
    expect(label(junction().actual)).toBe('ALL_RED'); // learned from the status report

    await engine.command('junction-a', { type: 'RETURN_TO_AUTOMATIC', operatorId: 'op-1' });
    await advance(2_500);
    expect(junction().mode).toBe('AUTOMATIC');
    expect(label(junction().actual)).toBe('GREEN(NS)');
  });

  it('in manual-ACK mode commands wait until an ACK is injected', async () => {
    const { plc, arrive, junction, advance } = await rig();
    plc.configure('junction-a', { autoAck: false });
    await arrive('car-1', 'EAST');
    await advance(1_000);

    const awaiting = plc.status('junction-a').awaiting;
    expect(awaiting?.target).toBe('GREEN(EW)');
    expect(label(junction().actual)).toBe('ALL_RED');

    expect(plc.inject('junction-a', { status: 'ACK' }).delivery).toBe('NOW');
    await advance(10);
    expect(label(junction().actual)).toBe('GREEN(EW)');
  });

  it('catches a controller that reports something other than what it was told', async () => {
    const { plc, arrive, junction, advance } = await rig();
    plc.configure('junction-a', { autoAck: false });
    await arrive('car-1', 'EAST');
    plc.inject('junction-a', {
      status: 'ACK',
      reportedSignals: { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' },
    });
    await advance(10);
    expect(junction().mode).toBe('DEGRADED');
    expect(junction().fault?.code).toBe('STATE_DIVERGENCE');
  });

  it('forwards an ACK for an unknown command id, which the engine ignores', async () => {
    const { plc, junction, advance, store } = await rig();
    plc.inject('junction-a', { status: 'ACK', commandId: 'junction-a-999' });
    await advance(10);
    expect(junction().mode).toBe('AUTOMATIC');
    expect(store.audit.at(-1)?.type).toBe('FEEDBACK_IGNORED');
  });

  it('validates injected delays and latencies', async () => {
    const { plc } = await rig();
    expect(() => plc.inject('junction-a', { status: 'ACK', delayMs: -1 })).toThrow('delay_ms');
    expect(() => plc.inject('junction-a', { status: 'ACK', delayMs: 60_000 })).toThrow('delay_ms');
    expect(() => plc.configure('junction-a', { latencyMs: 1.5 })).toThrow('latency_ms');
  });
});
