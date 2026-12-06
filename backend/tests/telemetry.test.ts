import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/domain/index.js';
import { Bench, makeConfig } from './bench.js';

describe('telemetry ingestion', () => {
  it('queues arrivals and dequeues clearances per approach', () => {
    const b = new Bench();
    b.arrive('fl-1', 'NORTH', 'FORKLIFT');
    b.arrive('tr-1', 'EAST', 'TRUCK');
    b.arrive('car-1', 'EAST');
    expect(b.queues()).toEqual({ NORTH: 1, SOUTH: 0, EAST: 2, WEST: 0 });

    b.clear('tr-1');
    expect(b.queues()).toEqual({ NORTH: 1, SOUTH: 0, EAST: 1, WEST: 0 });
  });

  it('never lets a queue go below zero', () => {
    const b = new Bench();
    const d = b.telemetry('VEHICLE_CLEARED', 'ghost', 'WEST');
    expect(d.outcome.code).toBe('CLEARED_UNMATCHED');
    expect(b.queues().WEST).toBe(0);

    b.arrive('car-1', 'WEST');
    b.clear('car-1');
    b.telemetry('VEHICLE_CLEARED', 'car-1', 'WEST', 'EMPLOYEE_VEHICLE', 5);
    expect(b.queues().WEST).toBe(0);
  });

  it('ignores an ARRIVED that shows up after the CLEARED it precedes', () => {
    const b = new Bench();
    b.telemetry('VEHICLE_CLEARED', 'agv-7', 'SOUTH', 'FORKLIFT', 2);
    const late = b.telemetry('VEHICLE_ARRIVED', 'agv-7', 'SOUTH', 'FORKLIFT', 1);

    expect(late.outcome).toMatchObject({ status: 'IGNORED', code: 'STALE_SEQUENCE' });
    expect(b.queues().SOUTH).toBe(0);
    expect(b.events('EVENT_STALE')).toHaveLength(1);
  });

  it('ignores a replayed sequence number for the same vehicle', () => {
    const b = new Bench();
    b.telemetry('VEHICLE_ARRIVED', 'tr-9', 'NORTH', 'TRUCK', 3);
    const replay = b.telemetry('VEHICLE_ARRIVED', 'tr-9', 'NORTH', 'TRUCK', 3);
    expect(replay.outcome.code).toBe('STALE_SEQUENCE');
    expect(b.queues().NORTH).toBe(1);
  });

  it('treats a newer ARRIVED after a clearance as a new trip', () => {
    const b = new Bench();
    b.arrive('fl-2', 'EAST', 'FORKLIFT');
    b.clear('fl-2');
    b.arrive('fl-2', 'WEST', 'FORKLIFT');
    expect(b.queues()).toMatchObject({ EAST: 0, WEST: 1 });
  });

  it('does not double count a repeated arrival while still queued', () => {
    const b = new Bench();
    b.arrive('car-3', 'NORTH');
    b.arrive('car-3', 'NORTH');
    expect(b.queues().NORTH).toBe(1);
  });

  it('rejects an approach the junction does not have', () => {
    const b = new Bench(makeConfig({ id: 'junction-t', directions: ['NORTH', 'SOUTH', 'EAST'] }));
    expect(() => b.arrive('car-1', 'WEST')).toThrow(DomainError);
  });

  it('measures waiting time with the server clock, not the device timestamp', () => {
    const b = new Bench();
    b.send({
      kind: 'TELEMETRY',
      event: {
        eventId: 'e-skewed',
        type: 'VEHICLE_ARRIVED',
        junctionId: 'junction-a',
        vehicleId: 'car-skew',
        vehicleType: 'EMPLOYEE_VEHICLE',
        direction: 'EAST',
        sequenceNo: 1,
        timestamp: 0, // sensor clock stuck at epoch
      },
    });
    expect(b.state.vehicles['car-skew']?.arrivedAt).toBe(b.now);
  });
});
