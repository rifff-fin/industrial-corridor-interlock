import type { LinkState } from '../api/stream';
import type { DeviceView, Direction, JunctionView } from '../api/types';

// All console state goes through this reducer. It is pure so the merge rules can be tested
// without a browser (tests/store.test.ts).

export type BannerLevel = 'alarm' | 'warn' | 'info';

export interface Banner {
  id: number;
  level: BannerLevel;
  title: string;
  text: string;
  at: number;
}

export interface ConsoleState {
  boot: 'loading' | 'ready' | 'failed';
  bootError: string | null;
  bootAttempts: number;
  junctions: Record<string, JunctionView>;
  order: string[];
  /** Client time each junction's state last arrived, from any source. Guards the list poll's removals. */
  seenAt: Record<string, number>;
  selected: string | null;
  link: LinkState;
  /** Client time the stream last confirmed the selected junction's state (snapshot or ping). */
  lastUpdateAt: number | null;
  /** Server clock minus client clock, so countdowns use the server's notion of time. */
  skewMs: number;
  devices: Record<string, DeviceView>;
  banners: Banner[];
  /** Action keys with requests in flight; buttons read this to disable themselves. */
  busy: Record<string, number>;
  /** Arrivals sent but not yet confirmed, shown as "+n" next to the queue count. */
  pendingArrivals: Record<string, Partial<Record<Direction, number>>>;
  /** Bumped whenever audit rows arrive for the selected junction; the history panel refetches on it. */
  auditSeq: number;
  nextBannerId: number;
}

export type Action =
  /** requestedAt: when the list request went out (defaults to `at`). */
  | { type: 'BOOT_OK'; junctions: JunctionView[]; at: number; requestedAt?: number }
  | { type: 'BOOT_FAILED'; message: string }
  | { type: 'SELECT'; id: string }
  | { type: 'SNAPSHOT'; view: JunctionView; fresh: boolean; at: number }
  | { type: 'LINK'; state: LinkState }
  | { type: 'HEARD'; serverTime: string; at: number }
  | { type: 'AUDIT'; junctionId: string }
  | { type: 'DEVICE'; device: DeviceView }
  | { type: 'BANNER'; level: BannerLevel; title: string; text: string; at: number }
  | { type: 'DISMISS'; id: number }
  | { type: 'EXPIRE_BANNERS'; olderThan: number }
  | { type: 'BUSY'; key: string; delta: 1 | -1 }
  | { type: 'ARRIVAL_PENDING'; junctionId: string; direction: Direction; delta: 1 | -1 };

export const MAX_BANNERS = 4;

export const initialState: ConsoleState = {
  boot: 'loading',
  bootError: null,
  bootAttempts: 0,
  junctions: {},
  order: [],
  seenAt: {},
  selected: null,
  link: 'connecting',
  lastUpdateAt: null,
  skewMs: 0,
  devices: {},
  banners: [],
  busy: {},
  pendingArrivals: {},
  auditSeq: 0,
  nextBannerId: 1,
};

export function reducer(state: ConsoleState, action: Action): ConsoleState {
  switch (action.type) {
    case 'BOOT_OK': {
      // The list is re-polled. For junctions without a stream it is the only source, so it wins;
      // the selected junction has the live stream, so a poll response must not roll it back.
      const firstLoad = state.boot !== 'ready';
      let next: ConsoleState = { ...state, boot: 'ready', bootError: null };
      for (const view of action.junctions) {
        next = mergeView(next, view, firstLoad || view.id !== state.selected, action.at);
      }

      // The list also says which junctions exist. One it leaves out is gone (for example after a
      // restart on the in-memory store), unless its state arrived after this request went out:
      // a junction created while the poll was in flight is newer than the list.
      const listed = new Set(action.junctions.map((v) => v.id));
      const requestedAt = action.requestedAt ?? action.at;
      const gone = next.order.filter((id) => !listed.has(id) && (next.seenAt[id] ?? 0) < requestedAt);
      if (gone.length) next = forget(next, gone);

      if (!next.selected || !next.junctions[next.selected]) {
        const fallback = next.order[0] ?? null;
        const missing = state.selected;
        next = { ...next, selected: fallback, link: 'connecting', lastUpdateAt: null };
        if (missing) {
          const known = state.junctions[missing];
          const what = known ? `${known.name} (${missing})` : `"${missing}"`;
          const instead = fallback ? ` Showing ${next.junctions[fallback]?.name ?? fallback} instead.` : '';
          next = pushBanner(next, 'warn', 'Junction not found', `${what} does not exist on the server.${instead}`, action.at);
        }
      }
      return next;
    }

    case 'BOOT_FAILED':
      // Keep whatever we already had on screen; only the very first load shows the boot screen.
      return {
        ...state,
        boot: state.boot === 'ready' ? 'ready' : 'failed',
        bootError: action.message,
        bootAttempts: state.bootAttempts + 1,
      };

    case 'SELECT':
      if (state.selected === action.id) return state;
      return { ...state, selected: action.id, link: 'connecting', lastUpdateAt: null };

    case 'SNAPSHOT':
      return mergeView(state, action.view, action.fresh, action.at);

    case 'LINK':
      return state.link === action.state ? state : { ...state, link: action.state };

    case 'HEARD':
      // keep-alive from the stream: nothing changed, but what is on screen is confirmed current
      return { ...state, lastUpdateAt: action.at, skewMs: Date.parse(action.serverTime) - action.at };

    case 'AUDIT':
      return action.junctionId === state.selected ? { ...state, auditSeq: state.auditSeq + 1 } : state;

    case 'DEVICE':
      return { ...state, devices: { ...state.devices, [action.device.junction_id]: action.device } };

    case 'BANNER':
      return pushBanner(state, action.level, action.title, action.text, action.at);

    case 'DISMISS':
      return { ...state, banners: state.banners.filter((b) => b.id !== action.id) };

    case 'EXPIRE_BANNERS': {
      const kept = state.banners.filter((b) => b.level === 'alarm' || b.at >= action.olderThan);
      return kept.length === state.banners.length ? state : { ...state, banners: kept };
    }

    case 'BUSY': {
      const count = (state.busy[action.key] ?? 0) + action.delta;
      const busy = { ...state.busy };
      if (count > 0) busy[action.key] = count;
      else delete busy[action.key];
      return { ...state, busy };
    }

    case 'ARRIVAL_PENDING': {
      const forJunction = { ...state.pendingArrivals[action.junctionId] };
      const count = Math.max(0, (forJunction[action.direction] ?? 0) + action.delta);
      if (count > 0) forJunction[action.direction] = count;
      else delete forJunction[action.direction];
      return { ...state, pendingArrivals: { ...state.pendingArrivals, [action.junctionId]: forJunction } };
    }
  }
}

/**
 * Snapshots arrive from two places (HTTP responses and the SSE stream) and can overtake each other,
 * so an older version never replaces a newer one. A fresh snapshot (first after connecting) is
 * always taken as-is: after a backend restart without a database the version counter starts over.
 */
function mergeView(state: ConsoleState, view: JunctionView, fresh: boolean, at: number): ConsoleState {
  // even an outdated snapshot proves the junction still exists
  const seenAt = { ...state.seenAt, [view.id]: Math.max(at, state.seenAt[view.id] ?? 0) };
  const current = state.junctions[view.id];
  if (current && !fresh && view.version < current.version) return { ...state, seenAt };

  const isSelected = view.id === state.selected;
  return {
    ...state,
    junctions: { ...state.junctions, [view.id]: view },
    order: state.order.includes(view.id) ? state.order : [...state.order, view.id],
    seenAt,
    lastUpdateAt: isSelected ? at : state.lastUpdateAt,
    skewMs: isSelected ? Date.parse(view.server_time) - at : state.skewMs,
  };
}

/** Drops junctions the server no longer has, with everything kept per junction. */
function forget(state: ConsoleState, ids: string[]): ConsoleState {
  const drop = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => !ids.includes(id)));
  return {
    ...state,
    junctions: drop(state.junctions),
    order: state.order.filter((id) => !ids.includes(id)),
    seenAt: drop(state.seenAt),
    devices: drop(state.devices),
    pendingArrivals: drop(state.pendingArrivals),
  };
}

function pushBanner(state: ConsoleState, level: BannerLevel, title: string, text: string, at: number): ConsoleState {
  // the same message again just moves to the top instead of stacking up
  const others = state.banners.filter((b) => !(b.title === title && b.text === text));
  const banner: Banner = { id: state.nextBannerId, level, title, text, at };
  return { ...state, banners: [banner, ...others].slice(0, MAX_BANNERS), nextBannerId: state.nextBannerId + 1 };
}

export const isBusy = (state: ConsoleState, key: string) => (state.busy[key] ?? 0) > 0;

/** True when what is on screen may be out of date: the stream is not live, or the last poll failed. */
export const isStale = (state: ConsoleState) => state.link !== 'live' || state.bootError !== null;
