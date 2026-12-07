import { describe, expect, it } from 'vitest';
import { PHASE_OF, type Direction, type TelemetryEvent } from '../src/api/types';
import { planStressTest, responseCode } from '../src/lib/stress';
import { view } from './fixtures';

const telemetry = (step: { body: unknown }) => step.body as TelemetryEvent;

describe('stress test plan', () => {
  it('fires five requests, the fourth repeating the emergency event id', () => {
    const steps = planStressTest(view(), 'op-1');
    expect(steps).toHaveLength(5);
    expect(telemetry(steps[1]!).vehicle_type).toBe('EMERGENCY');
    expect(telemetry(steps[3]!)).toEqual(telemetry(steps[1]!));
    expect(steps[2]!.path).toBe('/api/junctions/junction-a/commands');
    expect(steps[4]!.path).toBe('/api/controller/ack');
  });

  it('sends the emergency on the axis that is not green, and the manual request against it', () => {
    const steps = planStressTest(view({ desired_state: 'GREEN(NS)' }), 'op-1');
    const emergency = telemetry(steps[1]!);
    const truck = telemetry(steps[0]!);
    const manual = steps[2]!.body as { direction: Direction };
    expect(PHASE_OF[emergency.direction]).toBe('EW');
    expect(PHASE_OF[truck.direction]).toBe('NS');
    expect(PHASE_OF[manual.direction]).toBe('NS');
  });

  it('also targets the other axis during yellow', () => {
    const emergency = telemetry(planStressTest(view({ desired_state: 'YELLOW(EW)' }), 'op-1')[1]!);
    expect(PHASE_OF[emergency.direction]).toBe('NS');
  });

  it('only uses approaches the junction has (T-junction)', () => {
    const t = view({ directions: ['NORTH', 'SOUTH', 'EAST'] });
    for (const step of planStressTest(t, 'op-1')) {
      const dir = (step.body as { direction?: Direction }).direction;
      if (dir) expect(t.directions).toContain(dir);
    }
  });

  it('never "stale-ACKs" the command that is actually in flight', () => {
    const j = view({
      controller: { status: 'ONLINE', pending_command: { id: 'junction-a-1', target: 'ALL_RED', issued_at: '', deadline: '' } },
    });
    expect((planStressTest(j, 'op-1')[4]!.body as { command_id: string }).command_id).toBe('junction-a-0');
  });

  it('gives every event a distinct id except the deliberate duplicate', () => {
    const ids = planStressTest(view(), 'op-1')
      .map((s) => (s.body as { event_id?: string }).event_id)
      .filter(Boolean);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('response summary', () => {
  it('reads outcome codes, controller deliveries and errors', () => {
    expect(responseCode({ status: 'IGNORED', code: 'DUPLICATE_EVENT' })).toBe('DUPLICATE_EVENT');
    expect(responseCode({ delivery: 'NOW', detail: '' })).toBe('DELIVERED_NOW');
    expect(responseCode({ error: { code: 'VALIDATION_FAILED' } })).toBe('VALIDATION_FAILED');
    expect(responseCode(null)).toBe('—');
  });
});
