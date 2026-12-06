import { ALL_RED_MS, YELLOW_MS, type JunctionConfig } from './config.js';
import { DomainError, InvariantViolation } from './errors.js';
import type {
  AuditRecord,
  AuditType,
  ControllerCommand,
  ControllerFeedback,
  JunctionInput,
  OperatorCommand,
  Outcome,
  TelemetryEvent,
} from './messages.js';
import { pickPhase, scoreAll, shouldSwitch } from './scheduler.js';
import {
  ALL_RED,
  assertLegalTransition,
  green,
  hasConflict,
  headsFor,
  interpretHeads,
  label,
  sameSignal,
  yellow,
} from './signals.js';
import {
  emergencyPhase,
  queuedVehicles,
  type JunctionState,
  type PendingCommand,
} from './state.js';
import {
  isFaulted,
  PHASE_OF,
  type Direction,
  type Mode,
  type Phase,
  type SignalHeads,
  type SignalState,
} from './types.js';

const REEVALUATE_MS = 1_000;
const TOMBSTONE_TTL_MS = 10 * 60_000;
const MIN_MANUAL_MS = 5_000;

export interface Decision {
  state: JunctionState;
  audit: AuditRecord[];
  commands: ControllerCommand[];
  outcome: Outcome;
  wakeAt: number | null;
  changed: boolean;
}

const applied = (code: string, message: string): Outcome => ({ status: 'APPLIED', code, message });
const ignored = (code: string, message: string): Outcome => ({ status: 'IGNORED', code, message });

const isDirection = (x: string): x is Direction => x in PHASE_OF;

/**
 * The whole junction state machine: (state, input, now) -> new state + side effects to perform.
 * Pure and synchronous; time only enters through `now`, so every test can drive the clock.
 */
export function decide(
  current: JunctionState,
  input: JunctionInput,
  now: number,
  config: JunctionConfig,
): Decision {
  const tx = new Transition(structuredClone(current), now, config);
  // On restart, whatever was in flight is resent before its old deadline gets judged.
  const restored = input.kind === 'RESTORE' ? tx.restore() : null;
  tx.expireDeadlines();
  tx.syncMode();
  const outcome = restored ?? tx.apply(input);
  tx.syncMode();
  tx.step();
  tx.prune();
  return tx.finish(current, outcome);
}

// Used when decide() throws InvariantViolation: stop commanding and hold the junction safe.
export function forceFailSafe(
  current: JunctionState,
  reason: string,
  now: number,
  config: JunctionConfig,
): Decision {
  const tx = new Transition(structuredClone(current), now, config);
  tx.log('INVARIANT_VIOLATION', reason);
  tx.fault('FAIL_SAFE', 'INVARIANT_VIOLATION', reason);
  return tx.finish(current, { status: 'REJECTED', code: 'INVARIANT_VIOLATION', message: reason });
}

export function nextWakeAt(s: JunctionState, config: JunctionConfig, now: number): number | null {
  const times: number[] = [];
  if (s.pending) times.push(s.pending.deadline);
  if (s.manual) times.push(s.manual.expiresAt);

  if (!s.pending && s.actual && s.actualSince !== null && s.mode !== 'FAIL_SAFE') {
    const since = s.actualSince;
    if (s.actual.aspect === 'YELLOW') {
      times.push(since + YELLOW_MS);
    } else if (s.actual.aspect === 'ALL_RED') {
      times.push(since + ALL_RED_MS);
    } else if (s.mode === 'AUTOMATIC') {
      const minEnd = since + config.minGreenMs;
      if (now < minEnd) {
        times.push(minEnd);
      } else if (queuedVehicles(s).some((v) => PHASE_OF[v.direction] !== s.actual?.phase)) {
        // waits keep growing, so keep re-scoring while someone is held at red
        times.push(now + REEVALUATE_MS, since + config.maxGreenMs);
      }
    }
  }

  const future = times.filter((t) => t > now);
  return future.length > 0 ? Math.min(...future) : null;
}

class Transition {
  readonly audit: AuditRecord[] = [];
  readonly commands: ControllerCommand[] = [];

  constructor(
    readonly state: JunctionState,
    readonly now: number,
    readonly config: JunctionConfig,
  ) {}

  finish(previous: JunctionState, outcome: Outcome): Decision {
    const changed =
      this.audit.length > 0 ||
      this.commands.length > 0 ||
      JSON.stringify(this.state) !== JSON.stringify(previous);
    if (changed) this.state.version = previous.version + 1;
    return {
      state: this.state,
      audit: this.audit,
      commands: this.commands,
      outcome,
      wakeAt: nextWakeAt(this.state, this.config, this.now),
      changed,
    };
  }

  apply(input: JunctionInput): Outcome {
    switch (input.kind) {
      case 'TELEMETRY':
        return this.onTelemetry(input.event);
      case 'OPERATOR':
        return input.command.type === 'MANUAL_GREEN_REQUEST'
          ? this.manualGreen(input.command)
          : this.returnToAutomatic(input.command);
      case 'CONTROLLER':
        return this.onFeedback(input.feedback);
      case 'TICK':
        return applied('TICK', 'timer tick');
      case 'RESTORE':
        return applied('RESTORED', 'handled before deadlines in decide()');
    }
  }

  // ---------------------------------------------------------------- restart

  /**
   * The persisted `actual` was confirmed before the crash and the controller holds its last
   * command, so it is trusted. Deadlines are absolute: a yellow that ran out while we were
   * down moves to ALL_RED straight away, which only ever makes a clearance longer.
   */
  restore(): Outcome {
    const s = this.state;
    const inFlight = s.pending;
    const summary = `${s.mode}, actual ${label(s.actual)}${inFlight ? `, ${label(inFlight.target)} unconfirmed` : ''}`;
    this.log('ENGINE_RESTARTED', `Engine restarted: ${summary}`, {
      version: s.version,
      desired: s.desired,
      actual: s.actual,
      pending: inFlight?.id ?? null,
    });
    if (!inFlight) return applied('RESTORED', summary);

    // Command ids are idempotent at the controller, so resending is safe whether or not it ran.
    s.pending = { ...inFlight, issuedAt: this.now, deadline: this.now + this.config.ackTimeoutMs };
    this.commands.push({
      commandId: inFlight.id,
      junctionId: s.junctionId,
      target: inFlight.target,
      signals: headsFor(inFlight.target, this.config.directions),
      issuedAt: this.now,
    });
    this.log(
      'SIGNAL_COMMANDED',
      `${label(s.actual)} -> ${label(inFlight.target)} (resent after restart)`,
      { commandId: inFlight.id, target: inFlight.target, reason: 'resend' },
      inFlight.target.phase,
    );
    return applied('RESTORED', summary);
  }

  // ---------------------------------------------------------------- telemetry

  private onTelemetry(ev: TelemetryEvent): Outcome {
    this.requireDirection(ev.direction);
    const s = this.state;
    const known = s.vehicles[ev.vehicleId];

    if (known && ev.sequenceNo <= known.lastSeq) {
      const message = `${ev.type} #${ev.sequenceNo} for ${ev.vehicleId} is behind #${known.lastSeq}; ignored`;
      this.log(
        'EVENT_STALE',
        message,
        { eventId: ev.eventId, vehicleId: ev.vehicleId, sequenceNo: ev.sequenceNo, lastSeq: known.lastSeq },
        ev.direction,
      );
      return ignored('STALE_SEQUENCE', message);
    }

    const data = {
      eventId: ev.eventId,
      vehicleId: ev.vehicleId,
      vehicleType: ev.vehicleType,
      sequenceNo: ev.sequenceNo,
      deviceTimestamp: ev.timestamp,
    };

    if (ev.type === 'VEHICLE_ARRIVED') {
      const stillQueued = known?.status === 'QUEUED' && known.direction === ev.direction;
      s.vehicles[ev.vehicleId] = {
        vehicleId: ev.vehicleId,
        type: ev.vehicleType,
        direction: ev.direction,
        status: 'QUEUED',
        lastSeq: ev.sequenceNo,
        // our clock, not the sensor's: a skewed device must not be able to fake a long wait
        arrivedAt: stillQueued && known ? known.arrivedAt : this.now,
        updatedAt: this.now,
      };
      const message = `${ev.vehicleType} ${ev.vehicleId} queued on ${ev.direction}`;
      this.log('VEHICLE_ARRIVED', message, data, ev.direction);
      if (ev.vehicleType === 'EMERGENCY' && isFaulted(s.mode)) {
        this.log(
          'EMERGENCY_UNSERVED',
          `Emergency ${ev.vehicleId} waiting on ${ev.direction} but junction is ${s.mode}`,
          data,
          ev.direction,
        );
      }
      return applied('QUEUED', message);
    }

    // Keep a tombstone even for an unseen vehicle, so its late ARRIVED is recognised as stale.
    const matched = known?.status === 'QUEUED';
    const direction = known?.direction ?? ev.direction;
    s.vehicles[ev.vehicleId] = {
      vehicleId: ev.vehicleId,
      type: known?.type ?? ev.vehicleType,
      direction,
      status: 'CLEARED',
      lastSeq: ev.sequenceNo,
      arrivedAt: known?.arrivedAt ?? this.now,
      updatedAt: this.now,
    };
    const message = matched
      ? `${ev.vehicleId} cleared ${direction}`
      : `${ev.vehicleId} cleared with no queued arrival; queue unchanged`;
    this.log('VEHICLE_CLEARED', message, { ...data, matched }, direction);
    return applied(matched ? 'DEQUEUED' : 'CLEARED_UNMATCHED', message);
  }

  // ---------------------------------------------------------------- operator

  private manualGreen(cmd: Extract<OperatorCommand, { type: 'MANUAL_GREEN_REQUEST' }>): Outcome {
    this.requireDirection(cmd.direction);
    const duration = cmd.durationMs ?? this.config.manualOverrideMs;
    if (
      !Number.isInteger(duration) ||
      duration < MIN_MANUAL_MS ||
      duration > this.config.maxManualOverrideMs
    ) {
      throw new DomainError(
        'INVALID_DURATION',
        `durationMs must be between ${MIN_MANUAL_MS} and ${this.config.maxManualOverrideMs}`,
      );
    }

    const s = this.state;
    if (isFaulted(s.mode)) {
      return this.reject(cmd, 'JUNCTION_FAULTED', `Junction is ${s.mode}; manual control is disabled until recovery`);
    }
    if (s.mode === 'EMERGENCY') {
      return this.reject(cmd, 'EMERGENCY_ACTIVE', 'Emergency preemption in progress; manual requests are refused until it clears');
    }

    const phase = PHASE_OF[cmd.direction];
    const held = s.manual;
    if (held && held.phase !== phase && held.operatorId !== cmd.operatorId) {
      const left = Math.ceil((held.expiresAt - this.now) / 1000);
      return this.reject(
        cmd,
        'MANUAL_CONFLICT',
        `${held.operatorId} holds a manual override for ${held.phase} (${left}s left)`,
      );
    }

    const type: AuditType = !held
      ? 'MANUAL_ACCEPTED'
      : held.phase === phase
        ? 'MANUAL_EXTENDED'
        : 'MANUAL_RETARGETED';
    s.manual = {
      phase,
      direction: cmd.direction,
      operatorId: cmd.operatorId,
      since: held && held.phase === phase ? held.since : this.now,
      expiresAt: this.now + duration,
    };
    const message = `${cmd.operatorId}: manual green ${cmd.direction} (${phase}) for ${Math.round(duration / 1000)}s`;
    this.log(type, message, { operatorId: cmd.operatorId, durationMs: duration, expiresAt: s.manual.expiresAt }, cmd.direction);
    return applied(type, message);
  }

  private returnToAutomatic(cmd: Extract<OperatorCommand, { type: 'RETURN_TO_AUTOMATIC' }>): Outcome {
    const s = this.state;
    switch (s.mode) {
      case 'AUTOMATIC':
        return ignored('ALREADY_AUTOMATIC', 'Junction is already automatic');
      case 'MANUAL': {
        const held = s.manual;
        s.manual = null;
        const message = `${cmd.operatorId} released the manual override`;
        this.log('MANUAL_RELEASED', message, { operatorId: cmd.operatorId, heldBy: held?.operatorId ?? null }, held?.direction ?? null);
        return applied('MANUAL_RELEASED', message);
      }
      case 'EMERGENCY':
        return this.reject(cmd, 'EMERGENCY_ACTIVE', 'Emergency preemption in progress; automatic resumes once it clears');
      case 'DEGRADED':
      case 'FAIL_SAFE':
        return this.startRecovery(cmd);
    }
  }

  private startRecovery(cmd: Extract<OperatorCommand, { type: 'RETURN_TO_AUTOMATIC' }>): Outcome {
    const s = this.state;
    if (s.controller === 'OFFLINE') {
      return this.reject(cmd, 'CONTROLLER_OFFLINE', 'Controller is offline; it has to report back before recovery');
    }
    if (s.recovering) return ignored('RECOVERY_IN_PROGRESS', 'Recovery is already running');

    s.recovering = true;
    this.log('RECOVERY_STARTED', `${cmd.operatorId} requested recovery from ${s.mode}`, {
      operatorId: cmd.operatorId,
      fault: s.fault?.code ?? null,
    });
    if (s.mode === 'FAIL_SAFE') this.setMode('DEGRADED', 'recovery: re-establishing a confirmed ALL_RED');
    return applied('RECOVERY_STARTED', 'Driving to a confirmed ALL_RED before resuming automatic control');
  }

  private reject(cmd: OperatorCommand, code: string, message: string): Outcome {
    this.log(
      'COMMAND_REJECTED',
      message,
      { command: cmd.type, operatorId: cmd.operatorId, code },
      cmd.type === 'MANUAL_GREEN_REQUEST' ? cmd.direction : null,
    );
    return { status: 'REJECTED', code, message };
  }

  // ---------------------------------------------------------------- controller

  private onFeedback(fb: ControllerFeedback): Outcome {
    const s = this.state;
    const commandId = fb.commandId ?? null;

    if (fb.status === 'OFFLINE') {
      s.controller = 'OFFLINE';
      s.pending = null;
      s.timedOut = null;
      this.setActual(null);
      this.log('CONTROLLER_OFFLINE', fb.reason ?? 'Controller reported offline', { commandId });
      this.fault('FAIL_SAFE', 'CONTROLLER_OFFLINE', 'controller offline, assuming its local all-red fallback');
      return applied('CONTROLLER_OFFLINE', 'Junction held in FAIL_SAFE');
    }

    if (s.controller === 'OFFLINE') {
      s.controller = 'ONLINE';
      this.log('CONTROLLER_ONLINE', 'Controller is responding again', { commandId });
    }

    if (fb.status === 'NACK') {
      if (!s.pending || s.pending.id !== commandId) return this.ignoreFeedback(fb);
      const cmd = s.pending;
      s.pending = null;
      const message = `Controller refused ${label(cmd.target)}${fb.reason ? `: ${fb.reason}` : ''}`;
      this.log('CONTROLLER_NACK', message, { commandId }, cmd.target.phase);
      this.fault('DEGRADED', 'COMMAND_REJECTED', message);
      return applied('NACK', message);
    }

    if (commandId === null) {
      if (fb.reportedSignals) this.reconcile(fb.reportedSignals);
      return applied('HEARTBEAT', 'Controller heartbeat');
    }
    if (s.pending?.id === commandId) {
      const cmd = s.pending;
      s.pending = null;
      s.timedOut = null; // anything older is superseded by this confirmation
      this.confirm(cmd, fb.reportedSignals, 'CONTROLLER_ACK');
      return applied('ACK', `${commandId} acknowledged`);
    }
    if (s.timedOut?.id === commandId) {
      const cmd = s.timedOut;
      s.timedOut = null;
      // Only useful while we are blind. Once something newer was sent or confirmed,
      // this reply describes the past and would rewind `actual`.
      if (s.pending || s.actual) return this.ignoreFeedback(fb, 'superseded late ACK');
      this.confirm(cmd, fb.reportedSignals, 'CONTROLLER_LATE_ACK');
      return applied('LATE_ACK', `${commandId} acknowledged after its deadline`);
    }
    return this.ignoreFeedback(fb);
  }

  private ignoreFeedback(fb: ControllerFeedback, why = 'unknown or settled command'): Outcome {
    const message = `${fb.status} ignored (${why} ${fb.commandId ?? '-'})`;
    this.log('FEEDBACK_IGNORED', message, { status: fb.status, commandId: fb.commandId ?? null });
    return ignored('STALE_FEEDBACK', message);
  }

  private confirm(
    cmd: PendingCommand,
    reported: SignalHeads | undefined,
    type: 'CONTROLLER_ACK' | 'CONTROLLER_LATE_ACK',
  ): void {
    const observed = reported ? this.readReport(reported) : cmd.target;
    if (!observed) return;

    const latencyMs = this.now - cmd.issuedAt;
    this.setActual(observed);
    this.log(type, `${label(observed)} confirmed after ${latencyMs}ms`, { commandId: cmd.id, latencyMs }, observed.phase);

    if (!sameSignal(observed, cmd.target)) {
      const message = `asked for ${label(cmd.target)}, controller shows ${label(observed)}`;
      this.log('STATE_DIVERGENCE', message, { commandId: cmd.id, desired: cmd.target, actual: observed }, observed.phase);
      this.fault('DEGRADED', 'STATE_DIVERGENCE', message);
    }
  }

  // Unsolicited status report (heartbeat with lights attached).
  private reconcile(heads: SignalHeads): void {
    const observed = this.readReport(heads);
    if (!observed) return;
    const s = this.state;

    if (s.actual === null) {
      if (s.pending) return; // its ACK will tell us; adopting this now could be overtaken
      s.timedOut = null;
      this.setActual(observed);
      this.log('CONTROLLER_ACK', `Controller reports ${label(observed)}`, { source: 'status-report' }, observed.phase);
      return;
    }
    // A report that already shows the in-flight target just means the ACK hasn't landed yet.
    if (sameSignal(observed, s.actual) || sameSignal(observed, s.pending?.target ?? null)) return;

    const message = `expected ${label(s.actual)}, controller reports ${label(observed)}`;
    this.log('STATE_DIVERGENCE', message, { desired: s.desired, actual: observed }, observed.phase);
    this.setActual(observed);
    this.fault('DEGRADED', 'STATE_DIVERGENCE', message);
  }

  private readReport(heads: SignalHeads): SignalState | undefined {
    if (hasConflict(heads)) {
      this.setActual(null);
      this.log('STATE_DIVERGENCE', 'Controller reports conflicting movements', { reported: heads });
      this.fault('FAIL_SAFE', 'CONFLICTING_GREENS_REPORTED', 'controller reports conflicting movements');
      return undefined;
    }
    const observed = interpretHeads(heads, this.config.directions);
    if (!observed) {
      this.setActual(null);
      this.log('STATE_DIVERGENCE', 'Controller report matches no valid signal state', { reported: heads });
      this.fault('DEGRADED', 'UNRECOGNISED_REPORT', 'controller report matches no valid signal state');
      return undefined;
    }
    return observed;
  }

  // ---------------------------------------------------------------- deadlines & modes

  expireDeadlines(): void {
    const s = this.state;
    if (s.pending && this.now >= s.pending.deadline) {
      const cmd = s.pending;
      s.pending = null;
      s.timedOut = cmd;
      this.setActual(null);
      this.log(
        'CONTROLLER_TIMEOUT',
        `No ACK for ${label(cmd.target)} within ${this.config.ackTimeoutMs}ms`,
        { commandId: cmd.id },
        cmd.target.phase,
      );
      this.fault('DEGRADED', 'ACK_TIMEOUT', `controller did not confirm ${label(cmd.target)}`);
    }
    if (s.manual && this.now >= s.manual.expiresAt) {
      this.log('MANUAL_EXPIRED', `Manual override by ${s.manual.operatorId} expired`, { operatorId: s.manual.operatorId }, s.manual.direction);
      s.manual = null;
    }
  }

  syncMode(): void {
    const s = this.state;
    if (isFaulted(s.mode)) return;
    if (s.manual && emergencyPhase(s)) {
      this.log(
        'MANUAL_CANCELLED',
        `Manual override by ${s.manual.operatorId} cancelled by emergency preemption`,
        { operatorId: s.manual.operatorId, reason: 'EMERGENCY' },
        s.manual.direction,
      );
      s.manual = null;
    }
    this.enterBaseMode();
  }

  private enterBaseMode(): void {
    const s = this.state;
    const emergency = emergencyPhase(s);
    if (emergency) this.setMode('EMERGENCY', `emergency vehicle waiting on ${emergency}`);
    else if (s.manual) this.setMode('MANUAL', `manual override by ${s.manual.operatorId}`);
    else this.setMode('AUTOMATIC', 'no overrides active');
  }

  fault(level: 'DEGRADED' | 'FAIL_SAFE', code: string, message: string): void {
    const s = this.state;
    // A second fault while already degraded: stop trusting the controller altogether.
    const mode: Mode = level === 'FAIL_SAFE' || isFaulted(s.mode) ? 'FAIL_SAFE' : 'DEGRADED';
    s.fault = { code, message, at: this.now };
    s.recovering = false;
    s.nextPhase = null;
    if (s.manual) {
      this.log(
        'MANUAL_CANCELLED',
        `Manual override by ${s.manual.operatorId} cancelled: ${code}`,
        { operatorId: s.manual.operatorId, reason: code },
        s.manual.direction,
      );
      s.manual = null;
    }
    // Stop waiting on anything in flight; if its ACK turns up late it still updates `actual`.
    if (s.pending) {
      s.timedOut = s.pending;
      s.pending = null;
    }
    s.desired = mode === 'FAIL_SAFE' ? ALL_RED : (s.actual ?? ALL_RED);
    this.setMode(mode, `${code}: ${message}`, { fault: code });
  }

  private setMode(mode: Mode, reason: string, data: Record<string, unknown> = {}): void {
    const s = this.state;
    if (s.mode === mode) return;
    const from = s.mode;
    s.mode = mode;
    this.log('MODE_CHANGED', `${from} -> ${mode}: ${reason}`, { from, to: mode, ...data });
  }

  // ---------------------------------------------------------------- signal sequencing

  step(): void {
    const s = this.state;
    if (s.pending || s.mode === 'FAIL_SAFE') return;

    if (s.actual === null) {
      // Startup or recovery: the controller is assumed to sit in its own all-red fallback.
      if (s.mode !== 'DEGRADED' || s.recovering) this.issue(ALL_RED, 'resync');
      return;
    }

    const elapsed = this.now - (s.actualSince ?? this.now);
    const { aspect, phase } = s.actual;

    if (aspect === 'YELLOW') {
      if (elapsed >= YELLOW_MS) this.issue(ALL_RED, 'clearance');
      return;
    }
    if (aspect === 'GREEN' && phase) {
      this.fromGreen(phase, elapsed);
      return;
    }

    if (elapsed < ALL_RED_MS) return;
    if (s.mode === 'DEGRADED') {
      if (!s.recovering) return;
      this.completeRecovery();
    }
    const next = this.chooseGreen();
    if (next) this.issue(green(next), s.mode.toLowerCase());
    else s.nextPhase = null;
  }

  private fromGreen(current: Phase, greenForMs: number): void {
    const s = this.state;
    switch (s.mode) {
      case 'DEGRADED':
        this.beginClearance(current, null, 'fault wind-down');
        return;
      case 'EMERGENCY': {
        const target = emergencyPhase(s);
        if (target && target !== current) {
          this.log(
            'EMERGENCY_PREEMPTION',
            `Cutting ${current} green short for emergency on ${target}`,
            { from: current, to: target, greenForMs },
            target,
          );
          this.beginClearance(current, target, 'emergency preemption');
        }
        return;
      }
      case 'MANUAL': {
        const target = s.manual?.phase;
        if (target && target !== current) this.beginClearance(current, target, 'manual override');
        return;
      }
      case 'AUTOMATIC': {
        const scores = scoreAll(queuedVehicles(s), this.now, this.config);
        const verdict = shouldSwitch(current, scores, greenForMs, s.lastGreenEnded, this.config);
        if (!verdict) return;
        this.log(
          'PHASE_DECISION',
          `${current} -> ${verdict.to} (${verdict.reason})`,
          { from: current, to: verdict.to, reason: verdict.reason, greenForMs, scores },
          verdict.to,
        );
        this.beginClearance(current, verdict.to, verdict.reason.toLowerCase());
        return;
      }
      case 'FAIL_SAFE':
        return;
    }
  }

  private chooseGreen(): Phase | null {
    const s = this.state;
    if (s.mode === 'EMERGENCY') return emergencyPhase(s);
    if (s.mode === 'MANUAL') return s.manual?.phase ?? null;

    const scores = scoreAll(queuedVehicles(s), this.now, this.config);
    const planned = s.nextPhase;
    if (planned && scores.some((x) => x.phase === planned && x.queue > 0)) return planned;

    const pick = pickPhase(scores, s.lastGreenEnded);
    if (pick) {
      this.log('PHASE_DECISION', `ALL_RED -> ${pick} (DEMAND)`, { to: pick, reason: 'DEMAND', scores }, pick);
    }
    return pick;
  }

  private completeRecovery(): void {
    const s = this.state;
    const fault = s.fault?.code ?? null;
    s.recovering = false;
    s.fault = null;
    this.log('RECOVERY_COMPLETED', 'Controller confirmed ALL_RED; resuming normal operation', { fault });
    this.enterBaseMode();
  }

  private beginClearance(from: Phase, next: Phase | null, reason: string): void {
    this.state.nextPhase = next;
    this.issue(yellow(from), reason);
  }

  private issue(target: SignalState, reason: string): void {
    const s = this.state;
    assertLegalTransition(s.actual, target);
    const signals = headsFor(target, this.config.directions);
    if (hasConflict(signals)) {
      throw new InvariantViolation(`refusing to command conflicting signals for ${label(target)}`);
    }

    s.commandSeq += 1;
    const id = `${s.junctionId}-${s.commandSeq}`;
    s.pending = { id, target, issuedAt: this.now, deadline: this.now + this.config.ackTimeoutMs };
    s.desired = target;
    if (target.aspect === 'GREEN') s.nextPhase = null;

    this.commands.push({ commandId: id, junctionId: s.junctionId, target, signals, issuedAt: this.now });
    this.log('SIGNAL_COMMANDED', `${label(s.actual)} -> ${label(target)} (${reason})`, { commandId: id, target, reason }, target.phase);
  }

  private setActual(next: SignalState | null): void {
    const s = this.state;
    const wasGreen = s.actual?.aspect === 'GREEN' ? s.actual.phase : null;
    if (wasGreen && !(next?.aspect === 'GREEN' && next.phase === wasGreen)) {
      s.lastGreenEnded[wasGreen] = this.now;
    }
    s.actual = next;
    s.actualSince = next ? this.now : null;
  }

  // ---------------------------------------------------------------- housekeeping

  prune(): void {
    const s = this.state;
    for (const [id, v] of Object.entries(s.vehicles)) {
      if (v.status === 'CLEARED' && this.now - v.updatedAt > TOMBSTONE_TTL_MS) delete s.vehicles[id];
    }
  }

  log(
    type: AuditType,
    message: string,
    data: Record<string, unknown> = {},
    where: Direction | Phase | null = null,
  ): void {
    const direction = where !== null && isDirection(where) ? where : null;
    const phase = direction ? PHASE_OF[direction] : (where as Phase | null);
    this.audit.push({
      junctionId: this.state.junctionId,
      at: this.now,
      type,
      mode: this.state.mode,
      direction,
      phase,
      message,
      data,
    });
  }

  private requireDirection(direction: Direction): void {
    if (!this.config.directions.includes(direction)) {
      throw new DomainError('INVALID_DIRECTION', `${this.config.id} has no ${direction} approach`);
    }
  }
}
