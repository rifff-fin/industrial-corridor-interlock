import {
  decide,
  DomainError,
  forceFailSafe,
  InvariantViolation,
  PHASE_OF,
  type AuditRecord,
  type Decision,
  type JunctionConfig,
  type JunctionInput,
  type JunctionState,
  type Outcome,
  type TelemetryEvent,
} from '../domain/index.js';
import { DuplicateEventError, type Clock, type JunctionStore, type SignalController } from './ports.js';

const RETRY_AFTER_FAILURE_MS = 1_000;

export interface ActorDeps {
  store: JunctionStore;
  controller: SignalController;
  clock: Clock;
  onUpdate?: (config: JunctionConfig, state: JunctionState, audit: AuditRecord[]) => void;
  onError?: (error: unknown, junctionId: string) => void;
}

/**
 * One actor per junction. Telemetry, operator commands, controller replies and timer ticks all
 * go through one promise chain, so decide -> persist -> dispatch never interleaves for a junction
 * however close together requests arrive. Different junctions run independently.
 */
export class JunctionActor {
  #state: JunctionState;
  #tail: Promise<unknown> = Promise.resolve();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(
    readonly config: JunctionConfig,
    state: JunctionState,
    private readonly deps: ActorDeps,
  ) {
    this.#state = state;
  }

  get state(): JunctionState {
    return this.#state;
  }

  submit(input: JunctionInput): Promise<Outcome> {
    return this.#enqueue(() => this.#process(input));
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  #enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(job);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  async #process(input: JunctionInput): Promise<Outcome> {
    if (this.#stopped) {
      return { status: 'REJECTED', code: 'JUNCTION_STOPPED', message: 'junction is shutting down' };
    }

    const event = input.kind === 'TELEMETRY' ? input.event : undefined;
    if (event && (await this.deps.store.hasEvent(event.eventId))) return this.#duplicate(event);

    const now = this.deps.clock.now();
    let decision: Decision;
    try {
      decision = decide(this.#state, input, now, this.config);
    } catch (err) {
      if (err instanceof DomainError) return { status: 'REJECTED', code: err.code, message: err.message };
      if (!(err instanceof InvariantViolation)) throw err;
      decision = forceFailSafe(this.#state, err.message, now, this.config);
    }

    if (decision.changed) {
      try {
        await this.deps.store.commit({
          junctionId: this.config.id,
          expectedVersion: this.#state.version,
          state: decision.state,
          audit: decision.audit,
          eventId: event?.eventId,
        });
      } catch (err) {
        // the same event id raced in for another junction and lost at the unique key
        if (err instanceof DuplicateEventError && event) return this.#duplicate(event);
        this.#arm(now + RETRY_AFTER_FAILURE_MS);
        throw err;
      }
      this.#state = decision.state;
      // Commands go out only once the decision is durable, never the other way round.
      for (const command of decision.commands) this.deps.controller.send(command);
      this.deps.onUpdate?.(this.config, this.#state, decision.audit);
    }

    this.#arm(decision.wakeAt);
    return decision.outcome;
  }

  async #duplicate(event: TelemetryEvent): Promise<Outcome> {
    const message = `event ${event.eventId} was already processed`;
    const record: AuditRecord = {
      junctionId: this.config.id,
      at: this.deps.clock.now(),
      type: 'EVENT_DUPLICATE',
      mode: this.#state.mode,
      direction: event.direction,
      phase: PHASE_OF[event.direction],
      message,
      data: { eventId: event.eventId, vehicleId: event.vehicleId },
    };
    await this.deps.store.appendAudit([record]);
    this.deps.onUpdate?.(this.config, this.#state, [record]);
    return { status: 'IGNORED', code: 'DUPLICATE_EVENT', message };
  }

  #arm(wakeAt: number | null): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (wakeAt === null || this.#stopped) return;

    const delay = Math.max(0, wakeAt - this.deps.clock.now());
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.submit({ kind: 'TICK' }).catch((err) => this.deps.onError?.(err, this.config.id));
    }, delay);
    this.#timer.unref?.();
  }
}
