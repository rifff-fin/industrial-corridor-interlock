import { describe, expect, it } from 'vitest';
import { initialState, isStale, MAX_BANNERS, reducer, type Action, type ConsoleState } from '../src/state/store';
import { view } from './fixtures';

const run = (actions: Action[], from: ConsoleState = initialState) => actions.reduce(reducer, from);
const T = Date.parse('2026-12-07T10:00:00.000Z');

describe('boot and selection', () => {
  it('selects the first junction when nothing is selected', () => {
    const s = run([{ type: 'BOOT_OK', junctions: [view(), view({ id: 'junction-b' })], at: T }]);
    expect(s.boot).toBe('ready');
    expect(s.order).toEqual(['junction-a', 'junction-b']);
    expect(s.selected).toBe('junction-a');
  });

  it('keeps a selection that came from the URL if the junction exists', () => {
    const s = run([
      { type: 'SELECT', id: 'junction-b' },
      { type: 'BOOT_OK', junctions: [view(), view({ id: 'junction-b' })], at: T },
    ]);
    expect(s.selected).toBe('junction-b');
  });

  it('falls back to the first junction when the URL names an unknown one, and says so', () => {
    const s = run([
      { type: 'SELECT', id: 'junction-z' },
      { type: 'BOOT_OK', junctions: [view()], at: T },
    ]);
    expect(s.selected).toBe('junction-a');
    expect(s.banners[0]?.title).toBe('Junction not found');
    expect(s.banners[0]?.text).toContain('"junction-z"');
  });

  it('drops a junction the server no longer lists and moves off it when it was selected', () => {
    // e.g. the backend restarted on the in-memory store and only junction-a came back
    const before = run([
      { type: 'BOOT_OK', junctions: [view(), view({ id: 'junction-b', name: 'Junction B' })], at: T },
      { type: 'SELECT', id: 'junction-b' },
      { type: 'LINK', state: 'live' },
      { type: 'DEVICE', device: { junction_id: 'junction-b' } as never },
    ]);
    const s = run([{ type: 'BOOT_OK', junctions: [view()], at: T + 20_000, requestedAt: T + 19_900 }], before);
    expect(s.order).toEqual(['junction-a']);
    expect(s.junctions['junction-b']).toBeUndefined();
    expect(s.devices['junction-b']).toBeUndefined();
    expect(s.selected).toBe('junction-a');
    expect(s.link).toBe('connecting');
    expect(s.banners[0]?.text).toBe('Junction B (junction-b) does not exist on the server. Showing Junction A instead.');
  });

  it('keeps a junction whose state arrived after the poll was sent', () => {
    // created by this console while an older list request was still in flight
    const booted = run([{ type: 'BOOT_OK', junctions: [view()], at: T }]);
    const s = run(
      [
        { type: 'SNAPSHOT', view: view({ id: 'junction-b' }), fresh: true, at: T + 5_000 },
        { type: 'SELECT', id: 'junction-b' },
        { type: 'BOOT_OK', junctions: [view()], at: T + 5_100, requestedAt: T + 4_900 },
      ],
      booted,
    );
    expect(s.order).toEqual(['junction-a', 'junction-b']);
    expect(s.selected).toBe('junction-b');
    expect(s.banners).toEqual([]);
  });

  it('only shows the boot failure before the first successful load', () => {
    const failed = run([{ type: 'BOOT_FAILED', message: 'down' }]);
    expect(failed.boot).toBe('failed');
    const later = run([{ type: 'BOOT_OK', junctions: [view()], at: T }, { type: 'BOOT_FAILED', message: 'down' }]);
    expect(later.boot).toBe('ready');
    expect(later.junctions['junction-a']).toBeDefined();
  });

  it('switching junction resets the link state', () => {
    const s = run([
      { type: 'BOOT_OK', junctions: [view(), view({ id: 'junction-b' })], at: T },
      { type: 'LINK', state: 'live' },
      { type: 'SELECT', id: 'junction-b' },
    ]);
    expect(s.link).toBe('connecting');
    expect(s.lastUpdateAt).toBeNull();
  });
});

describe('snapshot merging', () => {
  const booted = run([{ type: 'BOOT_OK', junctions: [view({ version: 5 })], at: T }]);

  it('never lets an older version overwrite a newer one', () => {
    const s = run([{ type: 'SNAPSHOT', view: view({ version: 4, mode: 'MANUAL' }), fresh: false, at: T }], booted);
    expect(s.junctions['junction-a']?.version).toBe(5);
    expect(s.junctions['junction-a']?.mode).toBe('AUTOMATIC');
  });

  it('does not let a list poll roll back the streamed junction, but updates the others', () => {
    const two = run([{ type: 'BOOT_OK', junctions: [view({ version: 5 }), view({ id: 'junction-b', version: 9 })], at: T }]);
    const s = run(
      [{ type: 'BOOT_OK', junctions: [view({ version: 3 }), view({ id: 'junction-b', version: 2, mode: 'DEGRADED' })], at: T }],
      two,
    );
    expect(s.junctions['junction-a']?.version).toBe(5);
    expect(s.junctions['junction-b']?.mode).toBe('DEGRADED');
  });

  it('takes newer versions', () => {
    const s = run([{ type: 'SNAPSHOT', view: view({ version: 6, mode: 'EMERGENCY' }), fresh: false, at: T }], booted);
    expect(s.junctions['junction-a']?.mode).toBe('EMERGENCY');
  });

  it('accepts a lower version when it is the first snapshot after reconnecting', () => {
    // e.g. the backend restarted on the in-memory store and its counter started over
    const s = run([{ type: 'SNAPSHOT', view: view({ version: 1 }), fresh: true, at: T }], booted);
    expect(s.junctions['junction-a']?.version).toBe(1);
  });

  it('tracks clock skew and freshness for the selected junction only', () => {
    const s = run(
      [
        { type: 'SNAPSHOT', view: view({ version: 6, server_time: '2026-12-07T10:00:02.000Z' }), fresh: false, at: T },
        { type: 'SNAPSHOT', view: view({ id: 'junction-b', server_time: '2026-12-07T10:00:09.000Z' }), fresh: false, at: T + 1 },
      ],
      booted,
    );
    expect(s.skewMs).toBe(2000);
    expect(s.lastUpdateAt).toBe(T);
    expect(s.order).toEqual(['junction-a', 'junction-b']);
  });
});

describe('banners', () => {
  const banner = (title: string, level: 'alarm' | 'warn' = 'warn', at = T): Action => ({ type: 'BANNER', level, title, text: 'x', at });

  it('stacks newest first, caps the stack and merges repeats', () => {
    const s = run([banner('a'), banner('b'), banner('a'), banner('c'), banner('d'), banner('e')]);
    expect(s.banners.map((b) => b.title)).toEqual(['e', 'd', 'c', 'a']);
    expect(s.banners).toHaveLength(MAX_BANNERS);
  });

  it('expires warnings but keeps alarms until dismissed', () => {
    const s = run([banner('alarm', 'alarm', T), banner('warn', 'warn', T), { type: 'EXPIRE_BANNERS', olderThan: T + 1 }]);
    expect(s.banners.map((b) => b.title)).toEqual(['alarm']);
    const dismissed = run([{ type: 'DISMISS', id: s.banners[0]!.id }], s);
    expect(dismissed.banners).toEqual([]);
  });
});

describe('in-flight and optimistic state', () => {
  it('counts concurrent requests per action key', () => {
    const s = run([
      { type: 'BUSY', key: 'arrival', delta: 1 },
      { type: 'BUSY', key: 'arrival', delta: 1 },
      { type: 'BUSY', key: 'arrival', delta: -1 },
    ]);
    expect(s.busy.arrival).toBe(1);
    expect(run([{ type: 'BUSY', key: 'arrival', delta: -1 }], s).busy).toEqual({});
  });

  it('tracks unconfirmed arrivals per approach and never goes negative', () => {
    const s = run([
      { type: 'ARRIVAL_PENDING', junctionId: 'junction-a', direction: 'EAST', delta: 1 },
      { type: 'ARRIVAL_PENDING', junctionId: 'junction-a', direction: 'EAST', delta: 1 },
      { type: 'ARRIVAL_PENDING', junctionId: 'junction-a', direction: 'EAST', delta: -1 },
      { type: 'ARRIVAL_PENDING', junctionId: 'junction-a', direction: 'WEST', delta: -1 },
    ]);
    expect(s.pendingArrivals['junction-a']).toEqual({ EAST: 1 });
  });

  it('only bumps the audit counter for the selected junction', () => {
    const booted = run([{ type: 'BOOT_OK', junctions: [view()], at: T }]);
    expect(run([{ type: 'AUDIT', junctionId: 'junction-b' }], booted).auditSeq).toBe(0);
    expect(run([{ type: 'AUDIT', junctionId: 'junction-a' }], booted).auditSeq).toBe(1);
  });
});

describe('staleness', () => {
  const live = run([{ type: 'BOOT_OK', junctions: [view()], at: T }, { type: 'LINK', state: 'live' }]);

  it('a ping confirms the state and updates the clock skew', () => {
    const s = run([{ type: 'HEARD', serverTime: '2026-12-07T10:00:31.500Z', at: T + 30_000 }], live);
    expect(s.lastUpdateAt).toBe(T + 30_000);
    expect(s.skewMs).toBe(1_500);
  });

  it('is stale when the stream is not live or the last poll failed', () => {
    expect(isStale(live)).toBe(false);
    expect(isStale(run([{ type: 'LINK', state: 'reconnecting' }], live))).toBe(true);
    const pollFailed = run([{ type: 'BOOT_FAILED', message: 'down' }], live);
    expect(isStale(pollFailed)).toBe(true);
    expect(isStale(run([{ type: 'BOOT_OK', junctions: [view()], at: T }], pollFailed))).toBe(false);
  });
});
