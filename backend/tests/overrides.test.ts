import { describe, expect, it } from 'vitest';
import { YELLOW_MS, label } from '../src/domain/index.js';
import { Bench, makeConfig, timelineViolations } from './bench.js';

function greenOn(b: Bench, direction: 'NORTH' | 'EAST') {
  b.arrive(`seed-${direction}`, direction);
  b.run(200);
}

describe('emergency preemption', () => {
  it('cuts the running green short (no min green wait) and serves the emergency phase', () => {
    const b = new Bench(makeConfig({ minGreenMs: 30_000 }));
    greenOn(b, 'NORTH');
    b.run(1_000);

    b.arrive('amb-1', 'EAST', 'EMERGENCY');
    expect(b.state.mode).toBe('EMERGENCY');
    expect(b.state.desired).toEqual({ aspect: 'YELLOW', phase: 'NS' });
    expect(b.events('EMERGENCY_PREEMPTION')).toHaveLength(1);

    b.runUntil(() => b.actualLabel() === 'GREEN(EW)');
    expect(b.timeline.slice(-3).map((s) => label(s.actual))).toEqual(['YELLOW(NS)', 'ALL_RED', 'GREEN(EW)']);
    expect(timelineViolations(b.timeline)).toEqual([]);
  });

  it('holds the emergency green past max green until the vehicle clears', () => {
    const b = new Bench(makeConfig({ minGreenMs: 5_000, maxGreenMs: 10_000 }));
    b.arrive('amb-1', 'EAST', 'EMERGENCY');
    b.arrive('car-1', 'NORTH');
    b.run(60_000);
    expect(b.actualLabel()).toBe('GREEN(EW)');

    b.clear('amb-1');
    expect(b.state.mode).toBe('AUTOMATIC');
    b.runUntil(() => b.actualLabel() === 'GREEN(NS)');
  });

  it('never goes YELLOW -> GREEN when the emergency is on the phase that is clearing', () => {
    const b = new Bench();
    greenOn(b, 'NORTH');
    b.clear('seed-NORTH');
    b.arrive('car-1', 'EAST');
    b.runUntil(() => b.actualLabel() === 'YELLOW(NS)');

    b.arrive('amb-1', 'SOUTH', 'EMERGENCY');
    b.runUntil(() => b.actualLabel() === 'GREEN(NS)');
    expect(b.timeline.slice(-3).map((s) => label(s.actual))).toEqual(['YELLOW(NS)', 'ALL_RED', 'GREEN(NS)']);
    expect(timelineViolations(b.timeline)).toEqual([]);
  });

  it('serves conflicting emergencies first come, first served', () => {
    const b = new Bench();
    b.arrive('amb-1', 'WEST', 'EMERGENCY');
    b.run(10);
    b.arrive('fire-1', 'NORTH', 'EMERGENCY');
    b.run(5_000);
    expect(b.actualLabel()).toBe('GREEN(EW)');

    b.clear('amb-1');
    b.runUntil(() => b.actualLabel() === 'GREEN(NS)');
    expect(b.state.mode).toBe('EMERGENCY');
  });
});

describe('manual override', () => {
  it('drives to the requested direction through the clearance sequence', () => {
    const b = new Bench();
    greenOn(b, 'EAST');
    const d = b.manual('NORTH', 'op-alice');
    expect(d.outcome.code).toBe('MANUAL_ACCEPTED');
    expect(b.state.mode).toBe('MANUAL');

    b.runUntil(() => b.actualLabel() === 'GREEN(NS)');
    expect(b.timeline.slice(-3).map((s) => label(s.actual))).toEqual(['YELLOW(EW)', 'ALL_RED', 'GREEN(NS)']);
  });

  it('holds the manual green even with heavy demand on the other phase', () => {
    const b = new Bench(makeConfig({ maxGreenMs: 10_000 }));
    b.manual('NORTH', 'op-alice', 60_000);
    for (let i = 0; i < 5; i++) b.arrive(`tr-${i}`, 'EAST', 'TRUCK');
    b.run(40_000);
    expect(b.actualLabel()).toBe('GREEN(NS)');
  });

  it('rejects a conflicting request from another operator', () => {
    const b = new Bench();
    b.manual('NORTH', 'op-alice');
    const d = b.manual('EAST', 'op-bob');
    expect(d.outcome).toMatchObject({ status: 'REJECTED', code: 'MANUAL_CONFLICT' });
    expect(b.state.manual?.operatorId).toBe('op-alice');
    expect(b.events('COMMAND_REJECTED')).toHaveLength(1);
  });

  it('lets the owner retarget and anyone extend the same phase', () => {
    const b = new Bench();
    b.manual('NORTH', 'op-alice', 30_000);
    expect(b.manual('SOUTH', 'op-bob', 30_000).outcome.code).toBe('MANUAL_EXTENDED');
    expect(b.manual('EAST', 'op-bob').outcome.code).toBe('MANUAL_RETARGETED');
    expect(b.state.manual?.phase).toBe('EW');
  });

  it('expires on its own and hands back to automatic', () => {
    const b = new Bench();
    b.manual('NORTH', 'op-alice', 20_000);
    b.run(19_000);
    expect(b.state.mode).toBe('MANUAL');
    b.run(1_500);
    expect(b.state.mode).toBe('AUTOMATIC');
    expect(b.events('MANUAL_EXPIRED')).toHaveLength(1);
  });

  it('RETURN_TO_AUTOMATIC releases it immediately', () => {
    const b = new Bench();
    b.manual('NORTH');
    expect(b.returnToAutomatic('op-bob').outcome.code).toBe('MANUAL_RELEASED');
    expect(b.state.mode).toBe('AUTOMATIC');
    expect(b.state.manual).toBeNull();
  });

  it('is cancelled outright by an emergency, not resumed afterwards', () => {
    const b = new Bench();
    b.manual('NORTH', 'op-alice', 120_000);
    b.run(500);
    b.arrive('amb-1', 'EAST', 'EMERGENCY');
    expect(b.state.mode).toBe('EMERGENCY');
    expect(b.state.manual).toBeNull();
    expect(b.events('MANUAL_CANCELLED')).toHaveLength(1);

    b.run(YELLOW_MS + 3_000);
    b.clear('amb-1');
    expect(b.state.mode).toBe('AUTOMATIC');
  });

  it('is refused while an emergency is active', () => {
    const b = new Bench();
    b.arrive('amb-1', 'EAST', 'EMERGENCY');
    expect(b.manual('NORTH').outcome).toMatchObject({ status: 'REJECTED', code: 'EMERGENCY_ACTIVE' });
    expect(b.returnToAutomatic().outcome.code).toBe('EMERGENCY_ACTIVE');
  });

  it('validates the requested duration', () => {
    const b = new Bench();
    expect(() => b.manual('NORTH', 'op-1', 1_000)).toThrow('durationMs');
    expect(() => b.manual('NORTH', 'op-1', 10 * 60_000)).toThrow('durationMs');
  });
});
