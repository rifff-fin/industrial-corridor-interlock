import type { JunctionView } from '../src/api/types';

export function view(overrides: Partial<JunctionView> = {}): JunctionView {
  return {
    id: 'junction-a',
    name: 'Junction A',
    version: 1,
    mode: 'AUTOMATIC',
    directions: ['NORTH', 'SOUTH', 'EAST', 'WEST'],
    desired_state: 'ALL_RED',
    actual_state: 'ALL_RED',
    desired_signals: { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' },
    actual_signals: { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' },
    in_sync: true,
    stage: null,
    next_phase: null,
    controller: { status: 'ONLINE', pending_command: null },
    queues: { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 },
    waiting: [],
    scores: [],
    manual: null,
    emergency: null,
    fault: null,
    recovering: false,
    timings: {
      yellow_ms: 5000,
      all_red_ms: 2000,
      min_green_ms: 8000,
      max_green_ms: 40000,
      starvation_ms: 60000,
      ack_timeout_ms: 3000,
      manual_override_ms: 60000,
      max_manual_override_ms: 300000,
    },
    server_time: '2026-12-07T10:00:00.000Z',
    ...overrides,
  };
}
