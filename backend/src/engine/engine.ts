import {
  buildJunctionConfig,
  createInitialState,
  DomainError,
  type ControllerFeedback,
  type JunctionConfigInput,
  type OperatorCommand,
  type Outcome,
  type TelemetryEvent,
} from '../domain/index.js';
import { JunctionActor, type ActorDeps } from './junction-actor.js';
import { JunctionExistsError, systemClock, type Clock } from './ports.js';

export type EngineDeps = Omit<ActorDeps, 'clock'> & { clock?: Clock };

export class InterlockEngine {
  readonly #actors = new Map<string, JunctionActor>();
  readonly #creating = new Set<string>();
  readonly #deps: ActorDeps;

  constructor(deps: EngineDeps) {
    this.#deps = { ...deps, clock: deps.clock ?? systemClock };
  }

  async start(): Promise<void> {
    for (const { config, state } of await this.#deps.store.loadAll()) {
      this.#actors.set(config.id, new JunctionActor(config, state, this.#deps));
    }
    // RESTORE resends anything left in flight and re-arms timers from the persisted deadlines
    await Promise.all(this.list().map((actor) => actor.submit({ kind: 'RESTORE' })));
    // then cross-check what we believe against what the field actually reports
    for (const actor of this.list()) this.#deps.controller.requestStatus?.(actor.config.id);
  }

  stop(): void {
    for (const actor of this.#actors.values()) actor.stop();
  }

  list(): JunctionActor[] {
    return [...this.#actors.values()];
  }

  get(junctionId: string): JunctionActor {
    const actor = this.#actors.get(junctionId);
    if (!actor) throw new DomainError('JUNCTION_NOT_FOUND', `no junction "${junctionId}"`);
    return actor;
  }

  async createJunction(input: JunctionConfigInput): Promise<JunctionActor> {
    const config = buildJunctionConfig(input);
    if (this.#actors.has(config.id) || this.#creating.has(config.id)) {
      throw new DomainError('JUNCTION_EXISTS', `junction "${config.id}" already exists`);
    }

    this.#creating.add(config.id);
    const now = this.#deps.clock.now();
    const state = createInitialState(config, now);
    try {
      await this.#deps.store.create(config, state, [
        {
          junctionId: config.id,
          at: now,
          type: 'JUNCTION_CREATED',
          mode: state.mode,
          direction: null,
          phase: null,
          message: `${config.name} created with approaches ${config.directions.join(', ')}`,
          data: { config },
        },
      ]);
    } catch (err) {
      if (err instanceof JunctionExistsError) {
        throw new DomainError('JUNCTION_EXISTS', `junction "${config.id}" already exists`);
      }
      throw err;
    } finally {
      this.#creating.delete(config.id);
    }

    const actor = new JunctionActor(config, state, this.#deps);
    this.#actors.set(config.id, actor);
    await actor.submit({ kind: 'TICK' }); // sends the initial ALL_RED sync to the controller
    return actor;
  }

  async ingest(event: TelemetryEvent): Promise<Outcome> {
    return this.get(event.junctionId).submit({ kind: 'TELEMETRY', event });
  }

  async command(junctionId: string, command: OperatorCommand): Promise<Outcome> {
    return this.get(junctionId).submit({ kind: 'OPERATOR', command });
  }

  async feedback(junctionId: string, feedback: ControllerFeedback): Promise<Outcome> {
    return this.get(junctionId).submit({ kind: 'CONTROLLER', feedback });
  }
}
