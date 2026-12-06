import {
  ALL_RED_MS,
  headsFor,
  label,
  PHASE_OF,
  queueCounts,
  queuedVehicles,
  sameSignal,
  scoreAll,
  YELLOW_MS,
  type AuditRecord,
  type JunctionConfig,
  type JunctionState,
  type Outcome,
} from '../domain/index.js';
import type { StoredAuditRecord } from '../engine/index.js';
import type { DeviceStatus, InjectionResult } from '../controller/simulated-plc.js';

const iso = (ms: number) => new Date(ms).toISOString();

// The wire format: snake_case and ISO timestamps, built from the internal state.
export function junctionView(config: JunctionConfig, state: JunctionState, now: number) {
  const queued = queuedVehicles(state);
  const emergency = queued.find((v) => v.type === 'EMERGENCY');
  const actual = state.actual;

  let stage = null;
  if (actual && state.actualSince !== null) {
    const hold = actual.aspect === 'YELLOW' ? YELLOW_MS : actual.aspect === 'ALL_RED' ? ALL_RED_MS : config.minGreenMs;
    stage = {
      aspect: actual.aspect,
      phase: actual.phase,
      since: iso(state.actualSince),
      hold_until: iso(state.actualSince + hold),
    };
  }

  return {
    id: config.id,
    name: config.name,
    version: state.version,
    mode: state.mode,
    directions: config.directions,
    desired_state: label(state.desired),
    actual_state: actual ? label(actual) : null,
    desired_signals: headsFor(state.desired, config.directions),
    actual_signals: actual ? headsFor(actual, config.directions) : null,
    in_sync: state.pending === null && sameSignal(state.desired, actual),
    stage,
    next_phase: state.nextPhase,
    controller: {
      status: state.controller,
      pending_command: state.pending
        ? {
            id: state.pending.id,
            target: label(state.pending.target),
            issued_at: iso(state.pending.issuedAt),
            deadline: iso(state.pending.deadline),
          }
        : null,
    },
    queues: queueCounts(state, config.directions),
    waiting: queued.map((v) => ({
      vehicle_id: v.vehicleId,
      vehicle_type: v.type,
      direction: v.direction,
      arrived_at: iso(v.arrivedAt),
    })),
    scores: scoreAll(queued, now, config).map((s) => ({
      phase: s.phase,
      queue: s.queue,
      top_priority: s.topPriority,
      oldest_wait_s: s.oldestWaitS,
      starving: s.starving,
      score: s.score,
    })),
    manual: state.manual
      ? {
          operator_id: state.manual.operatorId,
          direction: state.manual.direction,
          phase: state.manual.phase,
          since: iso(state.manual.since),
          expires_at: iso(state.manual.expiresAt),
        }
      : null,
    emergency: emergency
      ? { vehicle_id: emergency.vehicleId, direction: emergency.direction, phase: PHASE_OF[emergency.direction] }
      : null,
    fault: state.fault ? { code: state.fault.code, message: state.fault.message, at: iso(state.fault.at) } : null,
    recovering: state.recovering,
    timings: {
      yellow_ms: YELLOW_MS,
      all_red_ms: ALL_RED_MS,
      min_green_ms: config.minGreenMs,
      max_green_ms: config.maxGreenMs,
      starvation_ms: config.starvationMs,
      ack_timeout_ms: config.ackTimeoutMs,
      manual_override_ms: config.manualOverrideMs,
      max_manual_override_ms: config.maxManualOverrideMs,
    },
    server_time: iso(now),
  };
}

export type JunctionView = ReturnType<typeof junctionView>;

export function auditView(r: AuditRecord | StoredAuditRecord) {
  return {
    id: 'id' in r ? r.id : null,
    junction_id: r.junctionId,
    at: iso(r.at),
    type: r.type,
    mode: r.mode,
    direction: r.direction,
    phase: r.phase,
    message: r.message,
    data: r.data,
  };
}

export function outcomeView(outcome: Outcome, junction?: JunctionView) {
  return { status: outcome.status, code: outcome.code, message: outcome.message, ...(junction ? { junction } : {}) };
}

export function deviceView(d: DeviceStatus) {
  return {
    junction_id: d.junctionId,
    online: d.online,
    auto_ack: d.autoAck,
    latency_ms: d.latencyMs,
    shown_signals: d.shown,
    awaiting_command: d.awaiting ? { command_id: d.awaiting.commandId, target: d.awaiting.target } : null,
    scripted_response: d.scripted ? { status: d.scripted.status, delay_ms: d.scripted.delayMs } : null,
  };
}

export function injectionView(r: InjectionResult, device: DeviceStatus) {
  return { delivery: r.delivery, detail: r.detail, controller: deviceView(device) };
}
