import { useState } from 'react';
import { api, ApiError, raw } from '../api/client';
import type { AuditEntry, JunctionView } from '../api/types';
import { usePersistentState } from '../lib/persist';
import { planStressTest, responseCode } from '../lib/stress';
import { clockTime } from '../lib/time';
import { useConsole } from '../state/ConsoleProvider';
import { isBusy } from '../state/store';
import { Panel } from './Panel';

interface Row {
  label: string;
  status: number;
  code: string;
  ms: number;
}

interface Run {
  startedAt: string;
  rows: Row[];
  spreadMs: number;
  after: JunctionView | null;
  trail: AuditEntry[];
}

const SETTLE_MS = 400;

export function StressTest({ junction: j }: { junction: JunctionView }) {
  const { state, actions } = useConsole();
  const [operator] = usePersistentState('interlock.operator', 'op-console');
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = isBusy(state, 'stress');

  const start = async () => {
    setError(null);
    setRun(null);
    actions.setBusy('stress', true);
    const startedAt = new Date(Date.now() - 50).toISOString();
    try {
      const steps = planStressTest(j, operator.trim() || 'op-console');
      // All five go out in the same tick; nothing awaits between them.
      const t0 = performance.now();
      const sent = steps.map((s) => raw(s.method, s.path, s.body).then((r) => ({ r, at: performance.now() - t0 })));
      const results = await Promise.all(sent);
      const rows = results.map(({ r }, i) => ({ label: steps[i]!.label, status: r.status, code: responseCode(r.body), ms: r.ms }));

      // Let the engine finish what the inputs triggered, then read back the result and the processing order.
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      const [after, history] = await Promise.all([
        api.getJunction(j.id),
        api.history(j.id, {}, { limit: 100 }).then((page) => page.records.filter((r) => r.at >= startedAt)),
      ]);
      actions.ingest(after);
      setRun({ startedAt, rows, spreadMs: Math.round(Math.max(...results.map((x) => x.at))), after, trail: history.reverse() });
    } catch (err) {
      setError(err instanceof ApiError ? `${err.code}: ${err.message}` : String(err));
    } finally {
      actions.setBusy('stress', false);
    }
  };

  const checks = run ? evaluate(run) : [];

  return (
    <Panel title="Concurrent stress test" meta="5 requests, same tick">
      <p className="hint stress-intro">
        Fires a truck arrival, an emergency vehicle on the cross axis, a conflicting manual green request, the same
        emergency event again and a stale controller ACK, all at once. Watch the intersection: the emergency has to
        win through yellow and all-red, never a direct switch.
      </p>
      <div className="row">
        <button type="button" className="btn btn-primary grow" disabled={running} aria-busy={running} onClick={() => void start()}>
          {running ? 'Running…' : 'Run concurrent stress test'}
        </button>
      </div>
      {j.mode !== 'AUTOMATIC' && !running && !run && (
        <p className="hint hint-blocked">Junction is in {j.mode.replace('_', ' ')}; results differ from a clean run in AUTOMATIC.</p>
      )}
      {error && <p className="hint hint-error">Stress test failed: {error}</p>}

      {run && (
        <>
          <div className="section-label">Responses (all sent within {run.spreadMs} ms)</div>
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>Request</th>
                <th className="num">HTTP</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {run.rows.map((r, i) => (
                <tr key={i}>
                  <td className="mono">{i + 1}</td>
                  <td>{r.label}</td>
                  <td className="num">{r.status}</td>
                  <td className="mono">{r.code}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="section-label">Checks</div>
          <ul className="checks">
            {checks.map((c) => (
              <li key={c.text} className={c.ok ? 'is-ok' : 'is-bad'}>
                <span className="mono">{c.ok ? 'PASS' : 'FAIL'}</span> {c.text}
              </li>
            ))}
          </ul>

          <div className="section-label">Order the engine processed them in (audit log)</div>
          <ol className="trail mono">
            {run.trail.map((a, i) => (
              <li key={a.id ?? i}>
                <span className="muted">{clockTime(a.at, true)}</span> {a.type}
                <span className="trail-msg"> {a.message}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </Panel>
  );
}

function evaluate(run: Run): { ok: boolean; text: string }[] {
  const codes = run.rows.map((r) => r.code);
  const types = run.trail.map((a) => a.type);
  const after = run.after;
  const manual = codes[2] ?? '';
  return [
    { ok: run.rows.every((r) => r.status > 0 && r.status < 500), text: 'every request answered without a server error' },
    { ok: codes.filter((c) => c === 'DUPLICATE_EVENT').length === 1, text: 'the repeated emergency event was rejected exactly once' },
    {
      ok: manual === 'EMERGENCY_ACTIVE' || (manual === 'MANUAL_ACCEPTED' && types.includes('MANUAL_CANCELLED')),
      text:
        manual === 'MANUAL_ACCEPTED'
          ? 'manual request landed first and was cancelled by the emergency'
          : 'manual request was refused because the emergency got there first',
    },
    {
      ok: after?.mode === 'EMERGENCY' && after.manual === null,
      text: `junction is in EMERGENCY with no manual hold (now ${after?.mode ?? 'unknown'})`,
    },
    { ok: types.includes('FEEDBACK_IGNORED'), text: 'the stale ACK was ignored, not applied' },
    {
      ok: !types.includes('INVARIANT_VIOLATION'),
      text: 'no safety invariant was violated',
    },
  ];
}
