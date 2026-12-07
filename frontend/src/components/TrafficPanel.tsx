import { useState, type FormEvent } from 'react';
import { VEHICLE_TYPES, type Direction, type JunctionView, type VehicleType } from '../api/types';
import { vehicleId } from '../lib/ids';
import { TYPE_LABEL } from '../lib/labels';
import { useConsole } from '../state/ConsoleProvider';
import { Panel } from './Panel';

const NON_EMERGENCY: VehicleType[] = ['TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE'];
const pick = <T,>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)]!;

/**
 * Stands in for the corridor sensors. Arrivals are not blocked while one is in flight (sensors don't
 * wait either); instead each unconfirmed arrival shows as a dashed chip until the backend answers.
 */
export function TrafficPanel({ junction: j }: { junction: JunctionView }) {
  const { state, actions } = useConsole();
  const [direction, setDirection] = useState<Direction>(j.directions[0]!);
  const [type, setType] = useState<VehicleType>('FORKLIFT');
  const [vid, setVid] = useState(() => vehicleId('FORKLIFT'));
  const inFlight = state.busy.arrival ?? 0;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void actions.arrive(j.id, direction, type, vid.trim() || vehicleId(type));
    setVid(vehicleId(type));
  };

  const burst = () => {
    for (let i = 0; i < 5; i++) {
      const t = pick(NON_EMERGENCY);
      void actions.arrive(j.id, pick(j.directions), t, vehicleId(t));
    }
  };

  return (
    <Panel title="Telemetry simulator" meta={inFlight > 0 ? `${inFlight} in flight` : 'POST /api/telemetry/events'}>
      <div className="section-label">Vehicle arrival</div>
      <form className="row" onSubmit={submit}>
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
          <span>Type</span>
          <select
            value={type}
            onChange={(e) => {
              const t = e.target.value as VehicleType;
              setType(t);
              setVid(vehicleId(t));
            }}
          >
            {VEHICLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="field grow">
          <span>Vehicle id</span>
          <input className="mono" value={vid} maxLength={64} onChange={(e) => setVid(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-primary">
          Send arrival
        </button>
      </form>

      <div className="section-label">Emergency vehicle arrives from</div>
      <div className="row">
        {j.directions.map((d) => (
          <button
            key={d}
            type="button"
            className="btn btn-danger"
            onClick={() => void actions.arrive(j.id, d, 'EMERGENCY', vehicleId('EMERGENCY'))}
          >
            {d}
          </button>
        ))}
      </div>

      <div className="section-label">Background traffic</div>
      <div className="row">
        <button type="button" className="btn" onClick={burst}>
          5 random arrivals
        </button>
      </div>
      <p className="hint">
        Clear vehicles from the waiting list. Every event gets a new event_id and an increasing sequence_no, as a
        sensor would send them.
      </p>
    </Panel>
  );
}
