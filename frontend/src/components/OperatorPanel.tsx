import { useState } from 'react';
import type { Direction, JunctionView } from '../api/types';
import { usePersistentState } from '../lib/persist';
import { remainingMs, seconds, useNow } from '../lib/time';
import { useConsole } from '../state/ConsoleProvider';
import { isBusy } from '../state/store';
import { Panel } from './Panel';

/** Operators only send intents; the engine decides whether and when signals change. */
export function OperatorPanel({ junction: j }: { junction: JunctionView }) {
  const { state, actions } = useConsole();
  const now = useNow(1_000);
  const [operator, setOperator] = usePersistentState('interlock.operator', 'op-console');
  const [direction, setDirection] = useState<Direction>(j.directions[0]!);
  const [duration, setDuration] = useState(String(Math.round(j.timings.manual_override_ms / 1000)));

  const manualBusy = isBusy(state, 'manual');
  const autoBusy = isBusy(state, 'auto');
  const operatorId = operator.trim();
  const durationS = Number(duration);
  const maxS = Math.min(3600, Math.floor(j.timings.max_manual_override_ms / 1000));
  const durationOk = Number.isInteger(durationS) && durationS >= 5 && durationS <= maxS;

  // Shown next to the disabled button, so nobody has to guess why it is greyed out.
  let manualBlocked: string | null = null;
  if (j.mode === 'EMERGENCY') manualBlocked = 'Refused while an emergency preemption is active.';
  else if (j.mode === 'DEGRADED' || j.mode === 'FAIL_SAFE') manualBlocked = `Manual control is off in ${j.mode.replace('_', ' ')}; recover first.`;
  else if (!operatorId) manualBlocked = 'Enter an operator id.';
  else if (!durationOk) manualBlocked = `Duration must be a whole number of seconds, 5 to ${maxS}.`;

  let autoBlocked: string | null = null;
  if (j.recovering) autoBlocked = 'Recovery already in progress.';
  else if (j.mode === 'AUTOMATIC') autoBlocked = 'Already automatic.';
  else if (j.controller.status === 'OFFLINE') autoBlocked = 'Controller is offline; it has to report back before recovery.';
  else if (!operatorId) autoBlocked = 'Enter an operator id.';

  return (
    <Panel title="Operator" meta="POST /api/junctions/:id/commands">
      <div className="row">
        <label className="field grow">
          <span>Operator id</span>
          <input className="mono" value={operator} maxLength={64} onChange={(e) => setOperator(e.target.value)} />
        </label>
      </div>

      <div className="section-label">Manual green request</div>
      <div className="row">
        <label className="field">
          <span>Approach</span>
          <select value={direction} onChange={(e) => setDirection(e.target.value as Direction)}>
            {j.directions.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Hold (s)</span>
          <input
            className="mono input-short"
            type="number"
            min={5}
            max={maxS}
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn btn-primary grow"
          disabled={manualBusy || manualBlocked !== null}
          aria-busy={manualBusy}
          onClick={() => void actions.manualGreen(j.id, operatorId, direction, durationS)}
        >
          {manualBusy ? 'Requesting…' : 'Request manual green'}
        </button>
      </div>
      {manualBlocked && <p className="hint hint-blocked">{manualBlocked}</p>}

      <div className="section-label">Release / recover</div>
      <div className="row">
        <button
          type="button"
          className="btn grow"
          disabled={autoBusy || autoBlocked !== null}
          aria-busy={autoBusy}
          onClick={() => void actions.returnToAutomatic(j.id, operatorId)}
        >
          {autoBusy ? 'Sending…' : 'Return to automatic'}
        </button>
      </div>
      {autoBlocked && <p className="hint hint-blocked">{autoBlocked}</p>}

      <div className="holder">
        {j.manual ? (
          <>
            <span className="mono">{j.manual.operator_id}</span> holds {j.manual.phase} via {j.manual.direction},{' '}
            {seconds(remainingMs(j.manual.expires_at, now, state.skewMs))} left
          </>
        ) : (
          'No manual override held.'
        )}
      </div>
      <p className="hint">
        Policy: a request for the other phase from a different operator is refused (409) while an override is held;
        the same phase extends it; the holder can retarget. An emergency cancels manual control. Overrides expire on
        their own and the junction returns to automatic.
      </p>
    </Panel>
  );
}
