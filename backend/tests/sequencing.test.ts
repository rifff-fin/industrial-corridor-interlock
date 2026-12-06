import { describe, expect, it } from 'vitest';
import { ALL_RED_MS, YELLOW_MS, label } from '../src/domain/index.js';
import { Bench, makeConfig, timelineViolations } from './bench.js';

describe('signal sequencing', () => {
  it('starts from a confirmed ALL_RED and rests there with no demand', () => {
    const b = new Bench();
    expect(b.actualLabel()).toBe('ALL_RED');
    expect(b.state.mode).toBe('AUTOMATIC');
    b.run(30_000);
    expect(b.actualLabel()).toBe('ALL_RED');
  });

  it('serves the first demand from ALL_RED', () => {
    const b = new Bench();
    b.arrive('car-1', 'EAST');
    b.run(200);
    expect(b.actualLabel()).toBe('GREEN(EW)');
  });

  it('switches phases via YELLOW 5s then ALL_RED 2s, never GREEN to GREEN', () => {
    const b = new Bench();
    b.arrive('car-1', 'NORTH');
    b.run(200);
    b.clear('car-1');
    b.arrive('car-2', 'EAST');
    b.runUntil(() => b.actualLabel() === 'GREEN(EW)');

    const labels = b.timeline.map((s) => label(s.actual));
    expect(labels.slice(-4)).toEqual(['GREEN(NS)', 'YELLOW(NS)', 'ALL_RED', 'GREEN(EW)']);
    expect(timelineViolations(b.timeline)).toEqual([]);

    const [, y, r, g] = b.timeline.slice(-4);
    expect(r!.at - y!.at).toBeGreaterThanOrEqual(YELLOW_MS);
    expect(g!.at - r!.at).toBeGreaterThanOrEqual(ALL_RED_MS);
  });

  it('times the yellow from the controller ACK, so a slow ACK cannot shorten it', () => {
    const b = new Bench();
    b.arrive('car-1', 'NORTH');
    b.run(200);
    b.clear('car-1');
    b.arrive('car-2', 'WEST');
    b.ackDelayMs = 2_500; // still inside the 3s ACK timeout
    b.runUntil(() => b.actualLabel() === 'ALL_RED');

    const yellowConfirmed = b.events('CONTROLLER_ACK').find((a) => a.data.commandId && a.phase === 'NS' && a.message.startsWith('YELLOW'));
    const allRedCommanded = b.events('SIGNAL_COMMANDED').at(-1)!;
    expect(allRedCommanded.at - yellowConfirmed!.at).toBeGreaterThanOrEqual(YELLOW_MS);
  });

  it('respects min green before switching', () => {
    const b = new Bench(makeConfig({ minGreenMs: 10_000 }));
    b.arrive('car-1', 'NORTH');
    b.run(200);
    const greenAt = b.timeline.at(-1)!.at;
    b.arrive('truck-1', 'EAST', 'TRUCK');
    b.runUntil(() => b.state.desired.aspect === 'YELLOW');
    expect(b.now - greenAt).toBeGreaterThanOrEqual(10_000);
  });

  it('forces a switch at max green even under constant demand', () => {
    const b = new Bench(makeConfig({ minGreenMs: 5_000, maxGreenMs: 20_000 }));
    for (let i = 0; i < 6; i++) b.arrive(`ns-${i}`, i % 2 ? 'NORTH' : 'SOUTH', 'TRUCK');
    b.run(200);
    expect(b.actualLabel()).toBe('GREEN(NS)');
    const greenAt = b.timeline.at(-1)!.at;
    b.arrive('ew-1', 'EAST');
    b.runUntil(() => b.state.desired.aspect === 'YELLOW');

    expect(b.now - greenAt).toBeGreaterThanOrEqual(20_000);
    expect(b.events('PHASE_DECISION').at(-1)?.data.reason).toBe('MAX_GREEN');
  });

  it('keeps alternating under load in both directions (no starvation)', () => {
    const b = new Bench(makeConfig({ minGreenMs: 5_000, maxGreenMs: 15_000 }));
    for (let i = 0; i < 5; i++) {
      b.arrive(`ns-${i}`, 'NORTH', 'TRUCK');
      b.arrive(`ew-${i}`, 'EAST');
    }
    b.run(120_000);
    const greens = b.timeline.filter((s) => s.actual?.aspect === 'GREEN').map((s) => s.actual!.phase);
    expect(greens.length).toBeGreaterThan(4);
    for (let i = 1; i < greens.length; i++) expect(greens[i]).not.toBe(greens[i - 1]);
    expect(timelineViolations(b.timeline)).toEqual([]);
  });

  it('does not issue a new command while one is still unacknowledged', () => {
    const b = new Bench();
    b.autoAck = false;
    b.arrive('car-1', 'NORTH');
    expect(b.state.pending?.target).toEqual({ aspect: 'GREEN', phase: 'NS' });
    const sent = b.sent.length;
    b.arrive('car-2', 'EAST', 'EMERGENCY');
    expect(b.sent.length).toBe(sent);
  });
});
