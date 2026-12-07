import type { ReactNode } from 'react';
import type { JunctionView } from '../api/types';
import { MODE_SEVERITY } from '../lib/labels';
import { clockTime, elapsedMs, remainingMs, seconds, useNow } from '../lib/time';
import { useConsole } from '../state/ConsoleProvider';
import { Panel } from './Panel';

export function StatePanel({ junction: j }: { junction: JunctionView }) {
  const { state } = useConsole();
  const now = useNow(250);
  const skew = state.skewMs;
  const pending = j.controller.pending_command;

  let sync: ReactNode;
  if (j.in_sync) sync = 'IN SYNC';
  else if (pending) sync = <span className="tag sev-notice">AWAITING ACK</span>;
  else sync = <span className="tag sev-warn">DIVERGED</span>;

  let minGreen: ReactNode = '—';
  if (j.stage?.aspect === 'GREEN') {
    const left = j.timings.min_green_ms - elapsedMs(j.stage.since, now, skew);
    minGreen = left > 0 ? `${seconds(left)} left` : 'served';
  }

  let pendingText: ReactNode = 'none';
  if (pending) {
    const due = remainingMs(pending.deadline, now, skew);
    pendingText = (
      <>
        <span className="mono">{pending.id}</span> → {pending.target}
        {due > 0 ? <span className="muted"> · ACK due in {seconds(due)}</span> : <span className="tag sev-warn">OVERDUE</span>}
      </>
    );
  }

  const rows: [string, ReactNode][] = [
    [
      'Mode',
      <>
        <span className={`tag sev-${MODE_SEVERITY[j.mode]}`}>{j.mode.replace('_', ' ')}</span>
        {j.recovering && <span className="tag sev-notice">RECOVERING</span>}
      </>,
    ],
    ['Commanded (desired)', <span className="mono">{j.desired_state}</span>],
    ['Field (actual)', j.actual_state ? <span className="mono">{j.actual_state}</span> : <span className="tag sev-warn">UNKNOWN</span>],
    ['Sync', sync],
    [
      'Stage',
      j.stage ? (
        <span className="mono">
          {j.stage.aspect}
          {j.stage.phase ? `(${j.stage.phase})` : ''} since {clockTime(j.stage.since)}
        </span>
      ) : (
        '—'
      ),
    ],
    ['Minimum green', minGreen],
    ['Next phase', j.next_phase ?? '—'],
    [
      'Controller',
      <span className={`tag ${j.controller.status === 'ONLINE' ? 'sev-normal' : 'sev-alarm'}`}>{j.controller.status}</span>,
    ],
    ['Pending command', pendingText],
    [
      'Manual override',
      j.manual ? (
        <>
          <span className="mono">{j.manual.operator_id}</span> holds {j.manual.phase} ({j.manual.direction}) ·{' '}
          {seconds(remainingMs(j.manual.expires_at, now, skew))} left
        </>
      ) : (
        'none'
      ),
    ],
    [
      'Emergency',
      j.emergency ? (
        <>
          <span className="mono">{j.emergency.vehicle_id}</span> from {j.emergency.direction} → {j.emergency.phase}
        </>
      ) : (
        'none'
      ),
    ],
    [
      'Fault',
      j.fault ? (
        <span className="fault-text">
          {j.fault.code}: {j.fault.message} <span className="mono">({clockTime(j.fault.at)})</span>
        </span>
      ) : (
        'none'
      ),
    ],
  ];

  return (
    <Panel title="Junction state" meta={<span className="mono">v{j.version}</span>}>
      <table className="kv">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th scope="row">{k}</th>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="section-label">Phase scores (automatic mode)</div>
      <table className="table">
        <thead>
          <tr>
            <th>Phase</th>
            <th className="num">Queue</th>
            <th className="num">Top prio</th>
            <th className="num">Oldest wait</th>
            <th>Starving</th>
            <th className="num">Score</th>
          </tr>
        </thead>
        <tbody>
          {j.scores.length === 0 ? (
            <tr>
              <td colSpan={6} className="table-empty">
                No demand.
              </td>
            </tr>
          ) : (
            j.scores.map((s) => (
              <tr key={s.phase}>
                <td className="mono">{s.phase}</td>
                <td className="num">{s.queue}</td>
                <td className="num">{s.top_priority}</td>
                <td className="num">{s.oldest_wait_s.toFixed(1)} s</td>
                <td>{s.starving ? <span className="tag sev-warn">YES</span> : 'no'}</td>
                <td className="num">{s.score.toFixed(1)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <p className="hint">
        <span className="mono">score = queue + 2·priority + 0.2·wait_s (≤120) + 1000 if starving</span>. Priority: truck 3,
        forklift 2, employee 1. Emergency vehicles preempt instead of competing on score.
      </p>
    </Panel>
  );
}
