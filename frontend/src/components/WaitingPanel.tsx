import type { JunctionView } from '../api/types';
import { TYPE_LABEL } from '../lib/labels';
import { elapsedMs, seconds, useNow } from '../lib/time';
import { useConsole } from '../state/ConsoleProvider';
import { isBusy } from '../state/store';
import { Panel } from './Panel';

/** Vehicles in the queues, oldest first, each with a button that sends its VEHICLE_CLEARED. */
export function WaitingPanel({ junction: j }: { junction: JunctionView }) {
  const { state, actions } = useConsole();
  const now = useNow(1_000);
  const total = j.waiting.length;

  return (
    <Panel title="Waiting vehicles" meta={`${total} queued`}>
      <div className="scroll-y">
        <table className="table">
          <thead>
            <tr>
              <th>Vehicle</th>
              <th>Type</th>
              <th>From</th>
              <th className="num">Waiting</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {total === 0 ? (
              <tr>
                <td colSpan={5} className="table-empty">
                  All approaches clear.
                </td>
              </tr>
            ) : (
              j.waiting.map((v) => {
                const busy = isBusy(state, `clear:${v.vehicle_id}`);
                return (
                  <tr key={v.vehicle_id} className={v.vehicle_type === 'EMERGENCY' ? 'is-emergency' : undefined}>
                    <td className="mono">{v.vehicle_id}</td>
                    <td>{TYPE_LABEL[v.vehicle_type]}</td>
                    <td>{v.direction}</td>
                    <td className="num">{seconds(elapsedMs(v.arrived_at, now, state.skewMs))}</td>
                    <td className="cell-action">
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busy}
                        aria-busy={busy}
                        onClick={() => void actions.clear(j.id, v)}
                        title="Send VEHICLE_CLEARED for this vehicle"
                      >
                        {busy ? 'Clearing…' : 'Clear'}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
