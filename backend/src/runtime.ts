import { auditView, junctionView } from './api/views.js';
import { LiveHub } from './api/live.js';
import { SimulatedPlc } from './controller/simulated-plc.js';
import {
  InterlockEngine,
  systemClock,
  type AuditReader,
  type Clock,
  type JunctionStore,
} from './engine/index.js';

export type StoreKind = 'mysql' | 'memory';

export interface Runtime {
  engine: InterlockEngine;
  plc: SimulatedPlc;
  hub: LiveHub;
  history: AuditReader;
  storeKind: StoreKind;
  clock: Clock;
  stop(): void;
}

// Wires engine, simulated PLC and the live hub together. Shared by main.ts and the API tests.
export function createRuntime(options: {
  store: JunctionStore & AuditReader;
  storeKind: StoreKind;
  plcLatencyMs?: number;
  /** Interval of the SSE `ping` event. */
  liveHeartbeatMs?: number;
  clock?: Clock;
  log?: (err: unknown) => void;
}): Runtime {
  const clock = options.clock ?? systemClock;
  const log = options.log ?? ((err) => console.error(err));
  const hub = new LiveHub(options.liveHeartbeatMs);
  const plc = new SimulatedPlc({ latencyMs: options.plcLatencyMs, onError: log });

  const engine = new InterlockEngine({
    store: options.store,
    controller: plc,
    clock,
    onError: log,
    onUpdate: (config, state, audit) => {
      hub.publish(config.id, 'snapshot', junctionView(config, state, clock.now()));
      if (audit.length > 0) hub.publish(config.id, 'audit', audit.map(auditView));
    },
  });
  plc.connect((junctionId, feedback) => engine.feedback(junctionId, feedback));

  return {
    engine,
    plc,
    hub,
    history: options.store,
    storeKind: options.storeKind,
    clock,
    stop() {
      hub.close();
      engine.stop();
      plc.stop();
    },
  };
}
