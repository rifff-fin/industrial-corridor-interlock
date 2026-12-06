import { describe, expect, it } from 'vitest';
import { YELLOW_MS } from '../src/domain/index.js';
import { Bench } from './bench.js';

function greenNs(): Bench {
  const b = new Bench();
  b.arrive('car-1', 'NORTH');
  b.run(200);
  expect(b.actualLabel()).toBe('GREEN(NS)');
  return b;
}

describe('restore after a restart', () => {
  it('resends an unconfirmed command with the same id and a fresh deadline', () => {
    const b = new Bench();
    b.autoAck = false;
    b.arrive('car-1', 'EAST');
    const inFlight = b.state.pending!;

    b.now += 60_000; // the process was down for a minute
    const d = b.send({ kind: 'RESTORE' });

    expect(d.commands).toEqual([expect.objectContaining({ commandId: inFlight.id, target: inFlight.target })]);
    expect(b.state.pending).toMatchObject({ id: inFlight.id, deadline: b.now + b.config.ackTimeoutMs });
    expect(b.state.mode).toBe('AUTOMATIC'); // the old deadline was not held against it
    expect(b.events('ENGINE_RESTARTED')).toHaveLength(1);

    b.ack();
    expect(b.actualLabel()).toBe('GREEN(EW)');
  });

  it('sends nothing when nothing was in flight', () => {
    const b = greenNs();
    b.now += 5_000;
    expect(b.send({ kind: 'RESTORE' }).commands).toEqual([]);
    expect(b.actualLabel()).toBe('GREEN(NS)');
  });

  it('moves a yellow that ran out during the outage straight to ALL_RED', () => {
    const b = greenNs();
    b.clear('car-1');
    b.arrive('car-2', 'WEST');
    b.runUntil(() => b.actualLabel() === 'YELLOW(NS)');
    const yellowAt = b.now;

    b.now += 30_000;
    const d = b.send({ kind: 'RESTORE' });
    expect(d.commands.map((c) => c.target)).toEqual([{ aspect: 'ALL_RED', phase: null }]);
    expect(b.now - yellowAt).toBeGreaterThanOrEqual(YELLOW_MS);
  });

  it('finishes a yellow that still has time left instead of cutting it', () => {
    const b = greenNs();
    b.clear('car-1');
    b.arrive('car-2', 'WEST');
    b.runUntil(() => b.actualLabel() === 'YELLOW(NS)');

    b.now += 1_000;
    expect(b.send({ kind: 'RESTORE' }).commands).toEqual([]);
    expect(b.wakeAt).toBe(b.state.actualSince! + YELLOW_MS);
  });

  it('expires a manual override whose time ran out during the outage', () => {
    const b = greenNs();
    b.manual('EAST', 'op-1', 20_000);
    b.run(10_000);
    b.now += 60_000;
    b.send({ kind: 'RESTORE' });
    expect(b.state.mode).toBe('AUTOMATIC');
    expect(b.events('MANUAL_EXPIRED')).toHaveLength(1);
  });

  it('comes back in FAIL_SAFE if that is where it was', () => {
    const b = greenNs();
    b.offline();
    b.now += 10_000;
    const d = b.send({ kind: 'RESTORE' });
    expect(b.state.mode).toBe('FAIL_SAFE');
    expect(d.commands).toEqual([]);
  });
});
