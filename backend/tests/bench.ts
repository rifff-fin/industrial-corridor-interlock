import {
  ALL_RED_MS,
  buildJunctionConfig,
  createInitialState,
  decide,
  isLegalTransition,
  label,
  queueCounts,
  sameSignal,
  YELLOW_MS,
  type AuditRecord,
  type AuditType,
  type ControllerCommand,
  type Decision,
  type Direction,
  type JunctionConfig,
  type JunctionConfigInput,
  type JunctionInput,
  type JunctionState,
  type OperatorCommand,
  type SignalHeads,
  type SignalState,
  type TelemetryType,
  type VehicleType,
} from '../src/domain/index.js';

export const T0 = 1_700_000_000_000;

export function makeConfig(overrides: Partial<JunctionConfigInput> = {}): JunctionConfig {
  return buildJunctionConfig({ id: 'junction-a', name: 'Junction A', ...overrides });
}

export interface Sample {
  at: number;
  actual: SignalState | null;
}

/**
 * Drives the pure state machine on a fake clock. By default it plays a well-behaved
 * controller that ACKs every command 50ms after it is issued.
 */
export class Bench {
  now = T0;
  state: JunctionState;
  audit: AuditRecord[] = [];
  sent: ControllerCommand[] = [];
  timeline: Sample[] = [];
  wakeAt: number | null = null;
  autoAck = true;
  ackDelayMs = 50;
  last!: Decision;

  private seqs = new Map<string, number>();
  private eventNo = 0;

  constructor(readonly config: JunctionConfig = makeConfig()) {
    this.state = createInitialState(config, this.now);
    this.tick(); // initial ALL_RED sync
    this.run(ALL_RED_MS + 100);
  }

  send(input: JunctionInput): Decision {
    const before = this.state.actual;
    const d = decide(this.state, input, this.now, this.config);
    this.state = d.state;
    this.audit.push(...d.audit);
    this.sent.push(...d.commands);
    this.wakeAt = d.wakeAt;
    this.last = d;
    if (!sameSignal(before, d.state.actual)) this.timeline.push({ at: this.now, actual: d.state.actual });
    return d;
  }

  tick(): Decision {
    return this.send({ kind: 'TICK' });
  }

  telemetry(
    type: TelemetryType,
    vehicleId: string,
    direction: Direction,
    vehicleType: VehicleType = 'EMPLOYEE_VEHICLE',
    sequenceNo?: number,
  ): Decision {
    const seq = sequenceNo ?? (this.seqs.get(vehicleId) ?? 0) + 1;
    this.seqs.set(vehicleId, Math.max(seq, this.seqs.get(vehicleId) ?? 0));
    this.eventNo += 1;
    return this.send({
      kind: 'TELEMETRY',
      event: {
        eventId: `evt-${this.eventNo}`,
        type,
        junctionId: this.config.id,
        vehicleId,
        vehicleType,
        direction,
        sequenceNo: seq,
        timestamp: this.now,
      },
    });
  }

  arrive(vehicleId: string, direction: Direction, vehicleType: VehicleType = 'EMPLOYEE_VEHICLE'): Decision {
    return this.telemetry('VEHICLE_ARRIVED', vehicleId, direction, vehicleType);
  }

  clear(vehicleId: string): Decision {
    const v = this.state.vehicles[vehicleId];
    return this.telemetry('VEHICLE_CLEARED', vehicleId, v?.direction ?? 'NORTH', v?.type ?? 'EMPLOYEE_VEHICLE');
  }

  operator(command: OperatorCommand): Decision {
    return this.send({ kind: 'OPERATOR', command });
  }

  manual(direction: Direction, operatorId = 'op-1', durationMs?: number): Decision {
    return this.operator({ type: 'MANUAL_GREEN_REQUEST', operatorId, direction, durationMs });
  }

  returnToAutomatic(operatorId = 'op-1'): Decision {
    return this.operator({ type: 'RETURN_TO_AUTOMATIC', operatorId });
  }

  ack(reportedSignals?: SignalHeads, commandId = this.state.pending?.id): Decision {
    return this.send({ kind: 'CONTROLLER', feedback: { status: 'ACK', commandId, reportedSignals } });
  }

  nack(): Decision {
    return this.send({ kind: 'CONTROLLER', feedback: { status: 'NACK', commandId: this.state.pending?.id, reason: 'test' } });
  }

  offline(): Decision {
    return this.send({ kind: 'CONTROLLER', feedback: { status: 'OFFLINE' } });
  }

  heartbeat(reportedSignals?: SignalHeads): Decision {
    return this.send({ kind: 'CONTROLLER', feedback: { status: 'ACK', reportedSignals } });
  }

  /** Advance the clock by `ms`, firing wake-ups (and auto-ACKs) in time order. */
  run(ms: number, until?: () => boolean): boolean {
    const end = this.now + ms;
    for (let guard = 0; guard < 100_000; guard++) {
      if (until?.()) return true;
      const p = this.state.pending;
      const ackAt = this.autoAck && p ? p.issuedAt + this.ackDelayMs : Infinity;
      const next = Math.min(ackAt, this.wakeAt ?? Infinity);
      if (next > end) break;
      this.now = Math.max(this.now, next);
      if (next === ackAt) this.ack();
      else this.tick();
    }
    this.now = end;
    return until?.() ?? false;
  }

  runUntil(until: () => boolean, maxMs = 120_000): void {
    if (!this.run(maxMs, until)) throw new Error(`condition not met within ${maxMs}ms`);
  }

  queues(): Record<Direction, number> {
    return queueCounts(this.state, this.config.directions);
  }

  events(type: AuditType): AuditRecord[] {
    return this.audit.filter((a) => a.type === type);
  }

  actualLabel(): string {
    return label(this.state.actual);
  }
}

// Every confirmed transition must be legal and the clearance stages must have run their full time.
export function timelineViolations(timeline: Sample[]): string[] {
  const problems: string[] = [];
  for (let i = 1; i < timeline.length; i++) {
    const prev = timeline[i - 1]!;
    const cur = timeline[i]!;
    if (!prev.actual || !cur.actual) continue;
    if (!isLegalTransition(prev.actual, cur.actual)) {
      problems.push(`illegal ${label(prev.actual)} -> ${label(cur.actual)} at +${cur.at - T0}`);
    }
    const held = cur.at - prev.at;
    if (prev.actual.aspect === 'YELLOW' && held < YELLOW_MS) {
      problems.push(`yellow held ${held}ms at +${cur.at - T0}`);
    }
    if (prev.actual.aspect === 'ALL_RED' && cur.actual.aspect === 'GREEN' && held < ALL_RED_MS) {
      problems.push(`all-red held ${held}ms at +${cur.at - T0}`);
    }
  }
  return problems;
}

// Small seeded PRNG so randomised tests are reproducible.
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
