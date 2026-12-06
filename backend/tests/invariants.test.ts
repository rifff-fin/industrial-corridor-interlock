import { describe, expect, it } from 'vitest';
import {
  DIRECTIONS,
  emergencyPhase,
  isFaulted,
  type VehicleType,
} from '../src/domain/index.js';
import { Bench, makeConfig, rng, timelineViolations } from './bench.js';

const TYPES: VehicleType[] = ['EMPLOYEE_VEHICLE', 'EMPLOYEE_VEHICLE', 'FORKLIFT', 'TRUCK', 'EMERGENCY'];
const OPERATORS = ['op-a', 'op-b'];

function assertConsistent(b: Bench): void {
  const s = b.state;
  if (s.mode === 'MANUAL') expect(s.manual).not.toBeNull();
  if (s.mode === 'EMERGENCY') expect(emergencyPhase(s)).not.toBeNull();
  if (s.mode === 'FAIL_SAFE') expect(s.pending).toBeNull();
  if (isFaulted(s.mode)) expect(s.manual).toBeNull();
  else expect(s.fault).toBeNull();
  if (s.pending) expect(s.desired).toEqual(s.pending.target);
}

// Random telemetry, operator commands and controller misbehaviour (NACKs, lost ACKs, late ACKs,
// going offline), in a random order. Any illegal command throws InvariantViolation and fails the test.
function soak(seed: number, steps: number): Bench {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const b = new Bench(makeConfig({ minGreenMs: 3_000, maxGreenMs: 12_000, starvationMs: 20_000, ackTimeoutMs: 1_500 }));
  b.autoAck = false;
  let vehicles = 0;

  for (let i = 0; i < steps; i++) {
    const x = r();
    if (b.state.pending && x < 0.45) {
      const y = r();
      if (y < 0.85) b.ack();
      else if (y < 0.95) b.nack();
      else b.run(2_000); // ACK lost
    } else if (x < 0.62) {
      vehicles += 1;
      b.arrive(`v${vehicles}`, pick(DIRECTIONS), pick(TYPES));
    } else if (x < 0.78) {
      const queued = Object.values(b.state.vehicles).filter((v) => v.status === 'QUEUED');
      if (queued.length > 0) b.clear(pick(queued).vehicleId);
    } else if (x < 0.83) {
      b.manual(pick(DIRECTIONS), pick(OPERATORS), 5_000 + Math.floor(r() * 20_000));
    } else if (x < 0.86) {
      b.returnToAutomatic(pick(OPERATORS));
    } else if (x < 0.87) {
      b.offline();
    } else if (x < 0.9) {
      if (b.state.timedOut && r() < 0.5) b.ack(undefined, b.state.timedOut.id);
      else b.heartbeat();
    } else if (x < 0.92) {
      b.now += Math.floor(r() * 20_000); // process dead for a while, then restarted
      b.send({ kind: 'RESTORE' });
    } else {
      b.run(Math.floor(r() * 6_000));
    }
    assertConsistent(b);
  }
  return b;
}

// SOAK_SEEDS=2000 npm test   for a longer run
const SEEDS = Number(process.env.SOAK_SEEDS ?? 40);
const STEPS = Number(process.env.SOAK_STEPS ?? 400);

describe('safety invariants under random input', () => {
  it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))('seed %i: only legal, fully timed transitions', (seed) => {
    const b = soak(seed, STEPS);
    expect(timelineViolations(b.timeline)).toEqual([]);

    // and it can always be brought back: healthy controller + one recovery request
    b.autoAck = true;
    b.heartbeat();
    b.run(5_000);
    b.returnToAutomatic('op-a');
    b.run(30_000);
    expect(isFaulted(b.state.mode)).toBe(false);
    expect(timelineViolations(b.timeline)).toEqual([]);
  });
});
