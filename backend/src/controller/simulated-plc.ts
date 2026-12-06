import {
  DomainError,
  label,
  type ControllerCommand,
  type ControllerFeedback,
  type FeedbackStatus,
  type SignalHeads,
} from '../domain/index.js';
import type { SignalController } from '../engine/index.js';

export type FeedbackSink = (junctionId: string, feedback: ControllerFeedback) => Promise<unknown>;

export interface InjectedResponse {
  status: FeedbackStatus;
  delayMs?: number;
  commandId?: string;
  reportedSignals?: SignalHeads;
}

export interface InjectionResult {
  delivery: 'NOW' | 'DELAYED' | 'NEXT_COMMAND';
  detail: string;
}

export interface DeviceStatus {
  junctionId: string;
  online: boolean;
  autoAck: boolean;
  latencyMs: number;
  shown: SignalHeads | null;
  awaiting: { commandId: string; target: string } | null;
  scripted: { status: 'ACK' | 'NACK'; delayMs: number } | null;
}

interface Scripted {
  status: 'ACK' | 'NACK';
  delayMs: number;
  reportedSignals?: SignalHeads;
}

interface Device {
  online: boolean;
  autoAck: boolean;
  latencyMs: number;
  shown: SignalHeads | null; // what the lamps display right now
  inbox: ControllerCommand | null; // received but not answered yet
  scripted: Scripted | null; // fault injected for the next command
  answers: Map<string, ReturnType<typeof setTimeout>>;
  timers: Set<ReturnType<typeof setTimeout>>;
}

export const MAX_INJECTED_DELAY_MS = 30_000;

/**
 * Stands in for the field PLC of each junction. By default it executes every command and
 * ACKs after `latencyMs`, reporting the lamps it now shows. Faults are injected through
 * `inject()` (behind POST /api/controller/ack): NACK, delayed ACK, OFFLINE, or a report that
 * disagrees with what was asked.
 */
export class SimulatedPlc implements SignalController {
  readonly #devices = new Map<string, Device>();
  #sink: FeedbackSink | null = null;

  constructor(
    private readonly options: {
      latencyMs?: number;
      onError?: (err: unknown, junctionId: string) => void;
    } = {},
  ) {}

  connect(sink: FeedbackSink): void {
    this.#sink = sink;
  }

  send(command: ControllerCommand): void {
    const d = this.#device(command.junctionId);
    if (!d.online) return; // an offline controller hears nothing

    d.inbox = command;
    const scripted = d.scripted;
    d.scripted = null;
    if (scripted) {
      this.#answerLater(command.junctionId, d, command, scripted.status, scripted.delayMs, scripted.reportedSignals);
    } else if (d.autoAck) {
      this.#answerLater(command.junctionId, d, command, 'ACK', d.latencyMs);
    }
  }

  requestStatus(junctionId: string): void {
    const d = this.#device(junctionId);
    if (!d.online) return;
    this.#emitLater(junctionId, d, { status: 'ACK', reportedSignals: d.shown ?? undefined }, d.latencyMs);
  }

  inject(junctionId: string, req: InjectedResponse): InjectionResult {
    const d = this.#device(junctionId);
    const delay = req.delayMs ?? 0;
    if (!Number.isInteger(delay) || delay < 0 || delay > MAX_INJECTED_DELAY_MS) {
      throw new DomainError('INVALID_DELAY', `delay_ms must be between 0 and ${MAX_INJECTED_DELAY_MS}`);
    }
    const when = delay > 0 ? 'DELAYED' : 'NOW';

    if (req.status === 'OFFLINE') {
      this.#cancelAll(d);
      d.online = false;
      d.inbox = null;
      d.scripted = null;
      // a PLC that loses its link drops to its own all-red fallback
      if (d.shown) d.shown = Object.fromEntries(Object.keys(d.shown).map((k) => [k, 'RED']));
      this.#emit(junctionId, { status: 'OFFLINE', reason: 'simulated controller offline' });
      return { delivery: 'NOW', detail: 'controller offline; lamps fell back to all-red' };
    }

    if (!d.online) {
      if (req.status === 'NACK') {
        throw new DomainError('CONTROLLER_OFFLINE', 'the controller is offline; send ACK to bring it back');
      }
      d.online = true;
      this.#emitLater(junctionId, d, { status: 'ACK', reportedSignals: d.shown ?? undefined }, delay);
      return { delivery: when, detail: 'controller back online, status report sent' };
    }

    if (req.commandId && req.commandId !== d.inbox?.commandId) {
      // lets an evaluator replay a stale or made-up id and watch the engine ignore it
      this.#emitLater(
        junctionId,
        d,
        { status: req.status, commandId: req.commandId, reportedSignals: req.reportedSignals },
        delay,
      );
      return { delivery: when, detail: `${req.status} forwarded for ${req.commandId}` };
    }

    const target = d.inbox;
    if (target) {
      const auto = d.answers.get(target.commandId);
      if (auto) clearTimeout(auto);
      this.#answerLater(junctionId, d, target, req.status, delay, req.reportedSignals);
      return { delivery: when, detail: `${req.status} for ${target.commandId} (${label(target.target)})` };
    }

    d.scripted = { status: req.status, delayMs: delay, reportedSignals: req.reportedSignals };
    return {
      delivery: 'NEXT_COMMAND',
      detail: `next command gets ${req.status}${delay ? ` after ${delay}ms` : ''}`,
    };
  }

  configure(junctionId: string, settings: { autoAck?: boolean; latencyMs?: number }): DeviceStatus {
    const d = this.#device(junctionId);
    if (settings.autoAck !== undefined) d.autoAck = settings.autoAck;
    if (settings.latencyMs !== undefined) {
      if (!Number.isInteger(settings.latencyMs) || settings.latencyMs < 0 || settings.latencyMs > 10_000) {
        throw new DomainError('INVALID_LATENCY', 'latency_ms must be between 0 and 10000');
      }
      d.latencyMs = settings.latencyMs;
    }
    return this.status(junctionId);
  }

  status(junctionId: string): DeviceStatus {
    const d = this.#device(junctionId);
    return {
      junctionId,
      online: d.online,
      autoAck: d.autoAck,
      latencyMs: d.latencyMs,
      shown: d.shown ? { ...d.shown } : null,
      awaiting: d.inbox ? { commandId: d.inbox.commandId, target: label(d.inbox.target) } : null,
      scripted: d.scripted ? { status: d.scripted.status, delayMs: d.scripted.delayMs } : null,
    };
  }

  stop(): void {
    for (const d of this.#devices.values()) this.#cancelAll(d);
  }

  #device(junctionId: string): Device {
    let d = this.#devices.get(junctionId);
    if (!d) {
      d = {
        online: true,
        autoAck: true,
        latencyMs: this.options.latencyMs ?? 150,
        shown: null,
        inbox: null,
        scripted: null,
        answers: new Map(),
        timers: new Set(),
      };
      this.#devices.set(junctionId, d);
    }
    return d;
  }

  #answerLater(
    junctionId: string,
    d: Device,
    command: ControllerCommand,
    status: 'ACK' | 'NACK',
    delayMs: number,
    reportedSignals?: SignalHeads,
  ): void {
    const timer = setTimeout(() => {
      d.answers.delete(command.commandId);
      if (!d.online) return; // went offline before answering
      if (d.inbox?.commandId === command.commandId) d.inbox = null;
      if (status === 'ACK') d.shown = reportedSignals ?? { ...command.signals };
      this.#emit(junctionId, {
        status,
        commandId: command.commandId,
        reportedSignals: status === 'ACK' ? { ...d.shown! } : undefined,
        reason: status === 'NACK' ? 'rejected by simulated controller' : undefined,
      });
    }, delayMs);
    timer.unref?.();
    d.answers.set(command.commandId, timer);
  }

  #emitLater(junctionId: string, d: Device, feedback: ControllerFeedback, delayMs: number): void {
    const timer = setTimeout(() => {
      d.timers.delete(timer);
      this.#emit(junctionId, feedback);
    }, delayMs);
    timer.unref?.();
    d.timers.add(timer);
  }

  #emit(junctionId: string, feedback: ControllerFeedback): void {
    if (!this.#sink) return;
    this.#sink(junctionId, feedback).catch((err) => this.options.onError?.(err, junctionId));
  }

  #cancelAll(d: Device): void {
    for (const t of d.answers.values()) clearTimeout(t);
    for (const t of d.timers) clearTimeout(t);
    d.answers.clear();
    d.timers.clear();
  }
}
