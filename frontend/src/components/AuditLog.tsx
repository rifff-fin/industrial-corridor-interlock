import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { AUDIT_TYPES, MODES, type AuditEntry, type AuditType, type Direction, type JunctionView, type Mode } from '../api/types';
import { clockTime } from '../lib/time';
import { useConsole } from '../state/ConsoleProvider';
import { Panel } from './Panel';

const PAGE = 50;
const MAX_RELOAD = 500;

// Groups are sent to the server as a comma list, like any single type.
const GROUPS: { label: string; types: AuditType[] }[] = [
  { label: 'Signal commands and ACKs', types: ['SIGNAL_COMMANDED', 'CONTROLLER_ACK', 'CONTROLLER_LATE_ACK', 'PHASE_DECISION'] },
  {
    label: 'Controller faults',
    types: ['CONTROLLER_NACK', 'CONTROLLER_TIMEOUT', 'CONTROLLER_OFFLINE', 'CONTROLLER_ONLINE', 'STATE_DIVERGENCE', 'FEEDBACK_IGNORED'],
  },
  { label: 'Mode changes and recovery', types: ['MODE_CHANGED', 'RECOVERY_STARTED', 'RECOVERY_COMPLETED', 'ENGINE_RESTARTED'] },
  { label: 'Vehicle telemetry', types: ['VEHICLE_ARRIVED', 'VEHICLE_CLEARED', 'EVENT_DUPLICATE', 'EVENT_STALE'] },
  {
    label: 'Operator commands',
    types: ['MANUAL_ACCEPTED', 'MANUAL_EXTENDED', 'MANUAL_RETARGETED', 'MANUAL_RELEASED', 'MANUAL_EXPIRED', 'MANUAL_CANCELLED', 'COMMAND_REJECTED'],
  },
  { label: 'Emergency', types: ['EMERGENCY_PREEMPTION', 'EMERGENCY_UNSERVED'] },
];

const ALARM_TYPES = new Set<AuditType>([
  'CONTROLLER_NACK',
  'CONTROLLER_TIMEOUT',
  'CONTROLLER_OFFLINE',
  'STATE_DIVERGENCE',
  'INVARIANT_VIOLATION',
  'EMERGENCY_UNSERVED',
]);
const WARN_TYPES = new Set<AuditType>([
  'COMMAND_REJECTED',
  'EVENT_DUPLICATE',
  'EVENT_STALE',
  'FEEDBACK_IGNORED',
  'MANUAL_CANCELLED',
  'CONTROLLER_LATE_ACK',
  'EMERGENCY_PREEMPTION',
]);

const severity = (t: AuditType) => (ALARM_TYPES.has(t) ? 'sev-alarm' : WARN_TYPES.has(t) ? 'sev-warn' : t === 'MODE_CHANGED' ? 'sev-notice' : '');

export function AuditLog({ junction: j }: { junction: JunctionView }) {
  const { state } = useConsole();
  const [type, setType] = useState('');
  const [direction, setDirection] = useState<Direction | ''>('');
  const [mode, setMode] = useState<Mode | ''>('');
  const [live, setLive] = useState(true);

  const [records, setRecords] = useState<AuditEntry[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState<'first' | 'refresh' | 'older' | null>('first');
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  // Only the latest request may write to the table, so fast filter changes can't leave stale rows behind.
  const requestNo = useRef(0);
  const shown = useRef(0);
  shown.current = records.length;

  const filter = { type: type || undefined, direction: direction || undefined, mode: mode || undefined };
  const filterKey = `${j.id}|${type}|${direction}|${mode}`;

  const load = useCallback(
    async (kind: 'first' | 'refresh') => {
      const no = ++requestNo.current;
      setLoading(kind);
      try {
        const limit = kind === 'refresh' ? Math.min(MAX_RELOAD, Math.max(PAGE, shown.current)) : PAGE;
        const page = await api.history(j.id, filter, { limit });
        if (no !== requestNo.current) return;
        setRecords(page.records);
        setNextBefore(page.next_before_id);
        setError(null);
      } catch (err) {
        if (no !== requestNo.current) return;
        setError(err instanceof ApiError ? `${err.code}: ${err.message}` : String(err));
      } finally {
        if (no === requestNo.current) setLoading(null);
      }
    },
    // filterKey stands for the junction id and the three filters `filter` is built from
    [filterKey],
  );

  // new filters or junction: start over
  useEffect(() => {
    setOpen(null);
    void load('first');
  }, [load]);

  // new audit rows on the live stream: reload what is on screen (debounced, bursts arrive together)
  useEffect(() => {
    if (!live || state.auditSeq === 0) return;
    const timer = setTimeout(() => void load('refresh'), 300);
    return () => clearTimeout(timer);
  }, [state.auditSeq, live, load]);

  const older = async () => {
    if (nextBefore === null) return;
    const no = ++requestNo.current;
    setLoading('older');
    try {
      const page = await api.history(j.id, filter, { limit: PAGE, beforeId: nextBefore });
      if (no !== requestNo.current) return;
      setRecords((rows) => [...rows, ...page.records]);
      setNextBefore(page.next_before_id);
    } catch (err) {
      if (no === requestNo.current) setError(err instanceof ApiError ? `${err.code}: ${err.message}` : String(err));
    } finally {
      if (no === requestNo.current) setLoading(null);
    }
  };

  const filtered = Boolean(type || direction || mode);

  return (
    <Panel
      title="Audit log"
      meta={
        <>
          {loading === 'refresh' && <span className="muted">updating · </span>}
          {records.length} shown · newest first · append-only
        </>
      }
    >
      <div className="row audit-filters">
        <label className="field grow">
          <span>Event type</span>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All event types</option>
            <optgroup label="Groups">
              {GROUPS.map((g) => (
                <option key={g.label} value={g.types.join(',')}>
                  {g.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Single type">
              {AUDIT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label className="field">
          <span>Direction</span>
          <select value={direction} onChange={(e) => setDirection(e.target.value as Direction | '')}>
            <option value="">Any</option>
            {j.directions.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Mode</span>
          <select value={mode} onChange={(e) => setMode(e.target.value as Mode | '')}>
            <option value="">Any</option>
            {MODES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
          Live
        </label>
        <button type="button" className="btn" onClick={() => void load('refresh')} disabled={loading === 'first'}>
          Refresh
        </button>
        {filtered && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setType('');
              setDirection('');
              setMode('');
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {error && <p className="hint hint-error">Could not load the audit log: {error}</p>}

      <div className="audit-scroll">
        <table className="table audit-table">
          <thead>
            <tr>
              <th className="num">ID</th>
              <th>Time</th>
              <th>Event</th>
              <th>Mode</th>
              <th>Dir</th>
              <th>Message</th>
            </tr>
          </thead>
          <tbody>
            {loading === 'first' && records.length === 0 ? (
              <tr>
                <td colSpan={6} className="table-empty">
                  Loading audit log…
                </td>
              </tr>
            ) : records.length === 0 ? (
              <tr>
                <td colSpan={6} className="table-empty">
                  {filtered ? 'No entries match these filters.' : 'No entries yet.'}
                </td>
              </tr>
            ) : (
              records.map((r, i) => {
                const key = r.id ?? -i;
                const expanded = open === key;
                return (
                  <Fragment key={key}>
                    <tr
                      className={`audit-row ${severity(r.type)}${expanded ? ' is-open' : ''}`}
                      onClick={() => setOpen(expanded ? null : key)}
                      aria-expanded={expanded}
                    >
                      <td className="num">{r.id ?? '—'}</td>
                      <td className="mono nowrap">{clockTime(r.at, true)}</td>
                      <td className="mono nowrap audit-type">{r.type}</td>
                      <td className="mono nowrap">{r.mode}</td>
                      <td className="mono">{r.direction ? r.direction.slice(0, 1) : (r.phase ?? '')}</td>
                      <td>{r.message}</td>
                    </tr>
                    {expanded && (
                      <tr className="audit-detail">
                        <td colSpan={6}>
                          <pre className="mono">{JSON.stringify({ at: r.at, phase: r.phase, ...r.data }, null, 2)}</pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="row audit-footer">
        <button type="button" className="btn" onClick={() => void older()} disabled={nextBefore === null || loading === 'older' || loading === 'first'}>
          {loading === 'older' ? 'Loading…' : nextBefore === null ? 'No older entries' : 'Load older'}
        </button>
        <span className="hint">Click a row for its recorded data. Filtering runs on the server.</span>
      </div>
    </Panel>
  );
}
