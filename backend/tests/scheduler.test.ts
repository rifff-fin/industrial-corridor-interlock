import { describe, expect, it } from 'vitest';
import {
  pickPhase,
  scorePhase,
  shouldSwitch,
  type Direction,
  type VehicleRecord,
  type VehicleType,
} from '../src/domain/index.js';

const NOW = 1_000_000;
const config = { starvationMs: 60_000, minGreenMs: 8_000, maxGreenMs: 40_000 };

let n = 0;
function v(direction: Direction, type: VehicleType = 'EMPLOYEE_VEHICLE', waitedMs = 0): VehicleRecord {
  n += 1;
  return {
    vehicleId: `v${n}`,
    type,
    direction,
    status: 'QUEUED',
    lastSeq: 1,
    arrivedAt: NOW - waitedMs,
    updatedAt: NOW - waitedMs,
  };
}

describe('phase scoring', () => {
  it('scores queue + top priority + wait, per the documented formula', () => {
    const s = scorePhase('NS', [v('NORTH', 'TRUCK', 10_000), v('SOUTH')], NOW, config);
    // 1*2 vehicles + 2*3 (truck) + 0.2*10s
    expect(s).toMatchObject({ queue: 2, topPriority: 3, oldestWaitS: 10, starving: false, score: 10 });
  });

  it('only counts vehicles on the phase being scored', () => {
    expect(scorePhase('EW', [v('NORTH', 'TRUCK')], NOW, config).score).toBe(0);
  });

  it('ranks a single truck above two staff cars', () => {
    const queued = [v('NORTH'), v('SOUTH'), v('EAST', 'TRUCK')];
    const scores = ['NS', 'EW'].map((p) => scorePhase(p as 'NS' | 'EW', queued, NOW, config));
    expect(pickPhase(scores, { NS: 0, EW: 0 })).toBe('EW');
  });

  it('adds the starvation bonus once the oldest vehicle has waited past the threshold', () => {
    const fresh = scorePhase('EW', [v('EAST', 'EMPLOYEE_VEHICLE', 59_000)], NOW, config);
    const starving = scorePhase('EW', [v('EAST', 'EMPLOYEE_VEHICLE', 60_000)], NOW, config);
    expect(fresh.starving).toBe(false);
    expect(starving.starving).toBe(true);
    expect(starving.score - fresh.score).toBeGreaterThan(999);
  });

  it('breaks ties toward the phase that has gone longest without green', () => {
    const queued = [v('NORTH'), v('EAST')];
    const scores = (['NS', 'EW'] as const).map((p) => scorePhase(p, queued, NOW, config));
    expect(pickPhase(scores, { NS: 500, EW: 100 })).toBe('EW');
    expect(pickPhase(scores, { NS: 100, EW: 500 })).toBe('NS');
  });
});

describe('switch decision while green', () => {
  const score = (queued: VehicleRecord[]) =>
    (['NS', 'EW'] as const).map((p) => scorePhase(p, queued, NOW, config));
  const ended = { NS: 0, EW: 0 };

  it('never switches before min green', () => {
    expect(shouldSwitch('NS', score([v('EAST', 'TRUCK', 30_000)]), 7_999, ended, config)).toBeNull();
  });

  it('stays put when nobody is waiting on the other phase', () => {
    expect(shouldSwitch('NS', score([v('NORTH')]), 30_000, ended, config)).toBeNull();
  });

  it('gaps out when the green phase is empty and the other side is waiting', () => {
    expect(shouldSwitch('NS', score([v('EAST')]), 8_000, ended, config)).toEqual({ to: 'EW', reason: 'GAP_OUT' });
  });

  it('holds against a weaker challenger, switches for a clearly stronger one', () => {
    const busyNs = [v('NORTH'), v('NORTH'), v('SOUTH'), v('SOUTH')];
    expect(shouldSwitch('NS', score([...busyNs, v('EAST')]), 9_000, ended, config)).toBeNull();
    const truckEw = [v('EAST', 'TRUCK', 20_000), v('WEST', 'TRUCK', 20_000), v('EAST')];
    expect(shouldSwitch('NS', score([...busyNs, ...truckEw]), 9_000, ended, config)).toEqual({
      to: 'EW',
      reason: 'HIGHER_DEMAND',
    });
  });

  it('forces the switch at max green regardless of score', () => {
    const queued = [v('NORTH', 'TRUCK'), v('NORTH'), v('SOUTH'), v('EAST')];
    expect(shouldSwitch('NS', score(queued), 40_000, ended, config)).toEqual({ to: 'EW', reason: 'MAX_GREEN' });
  });

  it('switches for a starving phase even if the running phase scores higher', () => {
    const queued = [v('NORTH', 'TRUCK'), v('NORTH', 'TRUCK'), v('SOUTH'), v('EAST', 'EMPLOYEE_VEHICLE', 61_000)];
    expect(shouldSwitch('NS', score(queued), 10_000, ended, config)).toEqual({ to: 'EW', reason: 'STARVATION' });
  });
});
