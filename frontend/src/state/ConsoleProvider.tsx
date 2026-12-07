import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import { openStream } from '../api/stream';
import type {
  ControllerInjection,
  Direction,
  InjectionResult,
  JunctionView,
  NewJunction,
  Outcome,
  VehicleType,
} from '../api/types';
import { eventId, nextSequence } from '../lib/ids';
import { initialState, reducer, type BannerLevel, type ConsoleState } from './store';

const LIST_POLL_MS = 10_000;
const BOOT_RETRY_MS = 5_000;
const BANNER_TTL_MS = 12_000;

export interface Actions {
  select(id: string): void;
  dismiss(id: number): void;
  arrive(junctionId: string, direction: Direction, type: VehicleType, vehicleId: string): Promise<void>;
  clear(junctionId: string, vehicle: { vehicle_id: string; vehicle_type: VehicleType; direction: Direction }): Promise<void>;
  manualGreen(junctionId: string, operatorId: string, direction: Direction, durationS?: number): Promise<void>;
  returnToAutomatic(junctionId: string, operatorId: string): Promise<void>;
  inject(body: ControllerInjection): Promise<InjectionResult | undefined>;
  configureController(junctionId: string, patch: { auto_ack?: boolean; latency_ms?: number }): Promise<void>;
  /** Resolves to null on success, or the error for the form to show inline. */
  createJunction(body: NewJunction): Promise<ApiError | null>;
  /** Push a junction state obtained outside the normal actions (the stress test). */
  ingest(view: JunctionView): void;
  setBusy(key: string, on: boolean): void;
}

interface ConsoleContextValue {
  state: ConsoleState;
  actions: Actions;
}

const ConsoleContext = createContext<ConsoleContextValue | null>(null);

const hashId = () => /^#\/([a-z0-9][a-z0-9-]*)/.exec(location.hash)?.[1] ?? null;

export function ConsoleProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState, (s) => ({ ...s, selected: hashId() }));
  // Bumped to force the stream to reopen when a poll shows the API is gone while the stream still looks open.
  const [streamEpoch, setStreamEpoch] = useState(0);
  const linkRef = useRef(state.link);
  linkRef.current = state.link;

  // ---- junction list: load, retry while the API is down, then keep polling for the other junctions
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const requestedAt = Date.now();
        const { junctions } = await api.listJunctions();
        if (cancelled) return;
        dispatch({ type: 'BOOT_OK', junctions, at: Date.now(), requestedAt });
        timer = setTimeout(load, LIST_POLL_MS);
      } catch (err) {
        if (cancelled) return;
        dispatch({ type: 'BOOT_FAILED', message: err instanceof Error ? err.message : String(err) });
        if (linkRef.current === 'live') setStreamEpoch((n) => n + 1);
        timer = setTimeout(load, BOOT_RETRY_MS);
      }
    };
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  // ---- selection lives in the URL (#/junction-b), so reload and back/forward keep it
  useEffect(() => {
    const onHash = () => {
      const id = hashId();
      if (id) dispatch({ type: 'SELECT', id });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (state.selected && hashId() !== state.selected) history.replaceState(null, '', `#/${state.selected}`);
  }, [state.selected]);

  // ---- live stream for the selected junction
  const ready = state.boot === 'ready';
  const selected = state.selected;
  useEffect(() => {
    if (!ready || !selected) return;
    return openStream(selected, {
      onSnapshot: (view, fresh) => dispatch({ type: 'SNAPSHOT', view, fresh, at: Date.now() }),
      onAudit: () => dispatch({ type: 'AUDIT', junctionId: selected }),
      onPing: (serverTime) => dispatch({ type: 'HEARD', serverTime, at: Date.now() }),
      onLink: (link) => dispatch({ type: 'LINK', state: link }),
    });
  }, [ready, selected, streamEpoch]);

  // ---- simulated controller status: not streamed, so refresh it whenever the junction changes
  const version = selected ? state.junctions[selected]?.version : undefined;
  useEffect(() => {
    if (!ready || !selected) return;
    const timer = setTimeout(() => {
      api
        .controllerStatus(selected)
        .then((device) => dispatch({ type: 'DEVICE', device }))
        .catch(() => undefined); // the link banner already covers an unreachable API
    }, 150);
    return () => clearTimeout(timer);
  }, [ready, selected, version]);

  // ---- warnings fade out; alarms stay until dismissed
  useEffect(() => {
    const timer = setInterval(() => dispatch({ type: 'EXPIRE_BANNERS', olderThan: Date.now() - BANNER_TTL_MS }), 2_000);
    return () => clearInterval(timer);
  }, []);

  const actions = useMemo<Actions>(() => {
    const banner = (level: BannerLevel, title: string, text: string) =>
      dispatch({ type: 'BANNER', level, title, text, at: Date.now() });

    const snapshot = (view: JunctionView | undefined) => {
      if (view) dispatch({ type: 'SNAPSHOT', view, fresh: false, at: Date.now() });
    };

    const report = (what: string, err: unknown) => {
      if (err instanceof ApiError) {
        snapshot(err.outcome?.junction);
        if (err.offline) {
          banner('alarm', 'API unreachable', `${what} was not delivered. ${err.message}.`);
        } else {
          const details = err.details.map((d) => `${d.path || 'body'}: ${d.message}`).join('; ');
          banner('warn', `${what} rejected`, `${err.status} ${err.code}: ${err.message}${details ? ` (${details})` : ''}`);
        }
      } else {
        banner('alarm', 'Console error', err instanceof Error ? err.message : String(err));
      }
    };

    const applied = (what: string, outcome: Outcome) => {
      snapshot(outcome.junction);
      if (outcome.status === 'IGNORED') banner('info', `${what}: ${outcome.code}`, outcome.message);
    };

    async function perform<T>(key: string, what: string, work: () => Promise<T>): Promise<T | undefined> {
      dispatch({ type: 'BUSY', key, delta: 1 });
      try {
        return await work();
      } catch (err) {
        report(what, err);
        return undefined;
      } finally {
        dispatch({ type: 'BUSY', key, delta: -1 });
      }
    }

    const telemetry = (
      junctionId: string,
      eventType: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED',
      v: { vehicle_id: string; vehicle_type: VehicleType; direction: Direction },
    ) =>
      api.sendTelemetry({
        event_id: eventId(),
        event_type: eventType,
        junction_id: junctionId,
        vehicle_id: v.vehicle_id,
        vehicle_type: v.vehicle_type,
        direction: v.direction,
        sequence_no: nextSequence(),
        timestamp: new Date().toISOString(),
      });

    return {
      select(id) {
        location.hash = `#/${id}`;
      },
      dismiss(id) {
        dispatch({ type: 'DISMISS', id });
      },
      async arrive(junctionId, direction, type, vehicleId) {
        dispatch({ type: 'ARRIVAL_PENDING', junctionId, direction, delta: 1 });
        await perform('arrival', 'Arrival', async () => {
          const outcome = await telemetry(junctionId, 'VEHICLE_ARRIVED', { vehicle_id: vehicleId, vehicle_type: type, direction });
          applied('Arrival', outcome);
        });
        dispatch({ type: 'ARRIVAL_PENDING', junctionId, direction, delta: -1 });
      },
      async clear(junctionId, vehicle) {
        await perform(`clear:${vehicle.vehicle_id}`, 'Clearance', async () => {
          applied('Clearance', await telemetry(junctionId, 'VEHICLE_CLEARED', vehicle));
        });
      },
      async manualGreen(junctionId, operatorId, direction, durationS) {
        await perform('manual', 'Manual green request', async () => {
          const outcome = await api.sendCommand(junctionId, {
            command: 'MANUAL_GREEN_REQUEST',
            operator_id: operatorId,
            direction,
            ...(durationS ? { duration_seconds: durationS } : {}),
          });
          applied('Manual green request', outcome);
        });
      },
      async returnToAutomatic(junctionId, operatorId) {
        await perform('auto', 'Return to automatic', async () => {
          applied('Return to automatic', await api.sendCommand(junctionId, { command: 'RETURN_TO_AUTOMATIC', operator_id: operatorId }));
        });
      },
      async inject(body) {
        const key = `plc:${body.status}${body.delay_ms ? ':delayed' : ''}`;
        return perform(key, `Controller ${body.status}`, async () => {
          const result = await api.injectController(body);
          dispatch({ type: 'DEVICE', device: result.controller });
          return result;
        });
      },
      async configureController(junctionId, patch) {
        await perform('plc:config', 'Controller settings', async () => {
          dispatch({ type: 'DEVICE', device: await api.configureController(junctionId, patch) });
        });
      },
      async createJunction(body) {
        dispatch({ type: 'BUSY', key: 'create', delta: 1 });
        try {
          const view = await api.createJunction(body);
          dispatch({ type: 'SNAPSHOT', view, fresh: true, at: Date.now() });
          location.hash = `#/${view.id}`;
          banner('info', 'Junction created', `${view.name} (${view.id}) is running in AUTOMATIC.`);
          return null;
        } catch (err) {
          if (err instanceof ApiError && !err.offline) return err;
          report('Create junction', err);
          return err instanceof ApiError ? err : new ApiError(0, 'CONSOLE', String(err));
        } finally {
          dispatch({ type: 'BUSY', key: 'create', delta: -1 });
        }
      },
      ingest(view) {
        snapshot(view);
      },
      setBusy(key, on) {
        dispatch({ type: 'BUSY', key, delta: on ? 1 : -1 });
      },
    };
  }, []);

  const value = useMemo(() => ({ state, actions }), [state, actions]);
  return <ConsoleContext.Provider value={value}>{children}</ConsoleContext.Provider>;
}

export function useConsole(): ConsoleContextValue {
  const ctx = useContext(ConsoleContext);
  if (!ctx) throw new Error('useConsole must be used inside <ConsoleProvider>');
  return ctx;
}

/** The junction on screen, or null while loading / when none exist. */
export function useSelectedJunction(): JunctionView | null {
  const { state } = useConsole();
  return state.selected ? (state.junctions[state.selected] ?? null) : null;
}
