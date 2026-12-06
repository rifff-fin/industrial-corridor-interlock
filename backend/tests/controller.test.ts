import { describe, expect, it } from 'vitest';
import { ALL_RED_MS } from '../src/domain/index.js';
import { Bench } from './bench.js';

function greenNs(): Bench {
  const b = new Bench();
  b.arrive('car-1', 'NORTH');
  b.run(200);
  expect(b.actualLabel()).toBe('GREEN(NS)');
  return b;
}

describe('desired vs actual state', () => {
  it('keeps desired and actual apart until the controller confirms', () => {
    const b = new Bench();
    b.autoAck = false;
    b.arrive('car-1', 'EAST');
    expect(b.state.desired).toEqual({ aspect: 'GREEN', phase: 'EW' });
    expect(b.state.actual).toEqual({ aspect: 'ALL_RED', phase: null });
    b.ack();
    expect(b.state.actual).toEqual({ aspect: 'GREEN', phase: 'EW' });
  });

  it('goes DEGRADED on an ACK timeout and marks actual as unknown', () => {
    const b = greenNs();
    b.autoAck = false;
    b.clear('car-1');
    b.arrive('car-2', 'EAST');
    b.run(12_000); // min green, then the YELLOW command is never acknowledged

    expect(b.state.mode).toBe('DEGRADED');
    expect(b.state.fault?.code).toBe('ACK_TIMEOUT');
    expect(b.state.actual).toBeNull();
    expect(b.state.pending).toBeNull();
  });

  it('uses a late ACK to learn the real state, then winds down to ALL_RED and holds', () => {
    const b = greenNs();
    b.autoAck = false;
    b.clear('car-1');
    b.arrive('car-2', 'EAST');
    b.run(12_000);
    const lateId = b.state.timedOut!.id;

    const d = b.ack(undefined, lateId);
    expect(d.outcome.code).toBe('LATE_ACK');
    expect(b.actualLabel()).toBe('YELLOW(NS)');

    b.autoAck = true;
    b.run(20_000);
    expect(b.actualLabel()).toBe('ALL_RED');
    expect(b.state.mode).toBe('DEGRADED');
  });

  it('goes DEGRADED on a NACK and winds the junction down safely', () => {
    const b = greenNs();
    b.autoAck = false;
    b.clear('car-1');
    b.arrive('car-2', 'EAST');
    b.run(9_000, () => b.state.pending !== null);
    b.nack();

    expect(b.state.mode).toBe('DEGRADED');
    expect(b.actualLabel()).toBe('GREEN(NS)');
    // wind-down starts straight away with a fresh YELLOW command
    expect(b.state.pending?.target).toEqual({ aspect: 'YELLOW', phase: 'NS' });
    b.autoAck = true;
    b.run(10_000);
    expect(b.actualLabel()).toBe('ALL_RED');
  });

  it('escalates to FAIL_SAFE if the controller also fails during wind-down', () => {
    const b = greenNs();
    b.autoAck = false;
    b.clear('car-1');
    b.arrive('car-2', 'EAST');
    b.run(9_000, () => b.state.pending !== null);
    b.nack();
    b.nack();
    expect(b.state.mode).toBe('FAIL_SAFE');
    expect(b.state.desired).toEqual({ aspect: 'ALL_RED', phase: null });
  });

  it('detects divergence when the controller reports something other than what was asked', () => {
    const b = new Bench();
    b.autoAck = false;
    b.arrive('car-1', 'EAST');
    b.ack({ NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' });

    expect(b.state.mode).toBe('DEGRADED');
    expect(b.state.fault?.code).toBe('STATE_DIVERGENCE');
    expect(b.actualLabel()).toBe('ALL_RED');
    expect(b.state.desired).toEqual({ aspect: 'ALL_RED', phase: null });
  });

  it('goes straight to FAIL_SAFE if the controller reports conflicting greens', () => {
    const b = greenNs();
    b.heartbeat({ NORTH: 'GREEN', SOUTH: 'GREEN', EAST: 'GREEN', WEST: 'RED' });
    expect(b.state.mode).toBe('FAIL_SAFE');
    expect(b.state.fault?.code).toBe('CONFLICTING_GREENS_REPORTED');
    expect(b.state.actual).toBeNull();
  });

  it('ignores a heartbeat that already shows the command in flight', () => {
    const b = new Bench();
    b.autoAck = false;
    b.arrive('car-1', 'EAST');
    b.heartbeat({ NORTH: 'RED', SOUTH: 'RED', EAST: 'GREEN', WEST: 'GREEN' });
    expect(b.state.mode).toBe('AUTOMATIC');
  });

  it('ignores ACKs for unknown or already settled commands', () => {
    const b = greenNs();
    const d = b.ack(undefined, 'junction-a-1');
    expect(d.outcome).toMatchObject({ status: 'IGNORED', code: 'STALE_FEEDBACK' });
    expect(b.state.mode).toBe('AUTOMATIC');
  });
});

describe('fail-safe and recovery', () => {
  it('goes FAIL_SAFE when the controller goes offline and stops commanding', () => {
    const b = greenNs();
    b.offline();
    expect(b.state.mode).toBe('FAIL_SAFE');
    expect(b.state.controller).toBe('OFFLINE');
    expect(b.state.actual).toBeNull();

    const sent = b.sent.length;
    b.arrive('amb-1', 'EAST', 'EMERGENCY');
    b.run(30_000);
    expect(b.sent.length).toBe(sent);
    expect(b.events('EMERGENCY_UNSERVED')).toHaveLength(1);
  });

  it('refuses recovery while the controller is still offline', () => {
    const b = greenNs();
    b.offline();
    expect(b.returnToAutomatic().outcome.code).toBe('CONTROLLER_OFFLINE');
  });

  it('recovers through a resync to ALL_RED once the controller is back', () => {
    const b = greenNs();
    b.offline();
    b.heartbeat();
    expect(b.state.controller).toBe('ONLINE');
    expect(b.state.mode).toBe('FAIL_SAFE');

    expect(b.returnToAutomatic().outcome.code).toBe('RECOVERY_STARTED');
    expect(b.state.pending?.target).toEqual({ aspect: 'ALL_RED', phase: null });
    b.run(ALL_RED_MS + 200);

    expect(b.state.mode).toBe('AUTOMATIC');
    expect(b.state.fault).toBeNull();
    expect(b.actualLabel()).toBe('GREEN(NS)');
  });

  it('recovers into EMERGENCY if an emergency vehicle waited during the outage', () => {
    const b = greenNs();
    b.offline();
    b.arrive('amb-1', 'EAST', 'EMERGENCY');
    b.heartbeat();
    b.returnToAutomatic();
    b.run(ALL_RED_MS + 200);
    expect(b.state.mode).toBe('EMERGENCY');
    expect(b.actualLabel()).toBe('GREEN(EW)');
  });

  it('cancels an active manual override when a fault hits', () => {
    const b = greenNs();
    b.manual('NORTH');
    b.offline();
    expect(b.state.manual).toBeNull();
    expect(b.events('MANUAL_CANCELLED')).toHaveLength(1);
    expect(b.manual('NORTH').outcome.code).toBe('JUNCTION_FAULTED');
  });

  it('recovers from DEGRADED after a known wind-down', () => {
    const b = greenNs();
    b.autoAck = false;
    b.clear('car-1');
    b.arrive('car-2', 'EAST');
    b.run(9_000, () => b.state.pending !== null);
    b.nack();
    b.autoAck = true;
    b.run(10_000);
    expect(b.state.mode).toBe('DEGRADED');

    b.returnToAutomatic();
    b.run(ALL_RED_MS + 200);
    expect(b.state.mode).toBe('AUTOMATIC');
    expect(b.actualLabel()).toBe('GREEN(EW)');
  });
});
