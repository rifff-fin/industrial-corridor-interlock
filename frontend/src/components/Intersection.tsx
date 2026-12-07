import { DIRECTIONS, type Direction, type JunctionView, type Light, type VehicleType } from '../api/types';
import { DIR_SHORT, MODE_SEVERITY, TYPE_LABEL } from '../lib/labels';
import { elapsedMs, remainingMs, seconds, useNow } from '../lib/time';
import { useConsole } from '../state/ConsoleProvider';
import { isStale } from '../state/store';
import { Panel } from './Panel';

// Schematic, top-down. Right-hand traffic: vehicles queue in the inbound lane on their right,
// and every approach has two signal heads beside the road: CMD (desired_signals, what the engine
// commanded) and FLD (actual_signals, what the controller reports it is showing).

const C = 200; // centre
const H = 44; // half-width of the junction box and of each road
const L = 156; // length of an arm
const MAX_CHIPS = 6;

type Point = [number, number];
type Anchor = 'start' | 'middle' | 'end';

function at(d: Direction, along: number, across: number): Point {
  switch (d) {
    case 'NORTH':
      return [C + across, C - H - along];
    case 'SOUTH':
      return [C - across, C + H + along];
    case 'EAST':
      return [C + H + along, C + across];
    case 'WEST':
      return [C - H - along, C - across];
  }
}

function box(a: Point, b: Point) {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(a[0] - b[0]), height: Math.abs(a[1] - b[1]) };
}

const CHIP_LETTER: Record<VehicleType, string> = { EMERGENCY: 'E', TRUCK: 'T', FORKLIFT: 'F', EMPLOYEE_VEHICLE: 'V' };

const pretty = (label: string | null) => (label ? label.replace('_', ' ').replace('(', ' ').replace(')', '') : 'UNKNOWN');

export function Intersection({ junction: j }: { junction: JunctionView }) {
  const { state } = useConsole();
  const pending = state.pendingArrivals[j.id] ?? {};
  const stale = isStale(state);

  return (
    <Panel
      title={`${j.name} · ${j.id}`}
      meta={
        <span className={`tag sev-${MODE_SEVERITY[j.mode]}${j.mode === 'FAIL_SAFE' ? ' blink' : ''}`}>{j.mode.replace('_', ' ')}</span>
      }
      className="intersection-panel"
    >
      <div className={`mimic${stale ? ' is-stale' : ''}`}>
        {stale && <div className="stale-flag">STALE · NOT LIVE</div>}
        <svg viewBox="0 0 400 400" role="img" aria-label={`${j.name} intersection: commanded ${j.desired_state}, field ${j.actual_state ?? 'unknown'}`}>
          <defs>
            <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="#b9bdc0" />
              <line x1="0" y1="0" x2="0" y2="6" stroke="#7d8489" strokeWidth="2" />
            </pattern>
          </defs>

          <rect x="0" y="0" width="400" height="400" className="ground" />
          <rect x={C - H} y={C - H} width={2 * H} height={2 * H} className="junction-box" />

          {DIRECTIONS.map((d) => (j.directions.includes(d) ? <Arm key={d} d={d} j={j} pending={pending[d] ?? 0} /> : <Closed key={d} d={d} />))}

          <Centre j={j} />
        </svg>
      </div>

      <table className="table signal-table">
        <thead>
          <tr>
            <th>Approach</th>
            <th>Commanded</th>
            <th>Field</th>
            <th className="num">Queue</th>
          </tr>
        </thead>
        <tbody>
          {j.directions.map((d) => {
            const want = j.desired_signals[d];
            const got = j.actual_signals?.[d];
            return (
              <tr key={d} className={want !== got ? 'is-mismatch' : undefined}>
                <td>{d}</td>
                <td>
                  <Aspect light={want} />
                </td>
                <td>
                  <Aspect light={got} />
                </td>
                <td className="num">
                  {j.queues[d] ?? 0}
                  {pending[d] ? <span className="optimistic"> +{pending[d]}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="hint">
        CMD = desired (engine) · FLD = actual (controller report) · dashed amber frame = the two differ · chips: E emergency, T
        truck, F forklift/AGV, V employee vehicle; dashed chip = arrival sent, not yet confirmed.
      </p>
    </Panel>
  );
}

function Arm({ d, j, pending }: { d: Direction; j: JunctionView; pending: number }) {
  const queue = j.waiting.filter((v) => v.direction === d);
  const shown = queue.slice(0, MAX_CHIPS);
  const overflow = queue.length - shown.length;
  const ghosts = Math.max(0, Math.min(pending, MAX_CHIPS - shown.length));
  const want = j.desired_signals[d];
  const got = j.actual_signals?.[d];
  const mismatch = want !== got;
  const [qx, qy] = at(d, L - 14, 22);
  const anchor: Anchor = d === 'EAST' ? 'start' : d === 'WEST' ? 'end' : 'middle';

  return (
    <g>
      <rect {...box(at(d, 0, -H), at(d, L, H))} className="road" />
      <line x1={at(d, 0, 0)[0]} y1={at(d, 0, 0)[1]} x2={at(d, L, 0)[0]} y2={at(d, L, 0)[1]} className="centreline" />
      <line x1={at(d, 3, -H + 2)[0]} y1={at(d, 3, -H + 2)[1]} x2={at(d, 3, -2)[0]} y2={at(d, 3, -2)[1]} className="stopline" />

      {shown.map((v, i) => {
        const [x, y] = at(d, 16 + i * 19, -22);
        return (
          <g key={v.vehicle_id}>
            <title>{`${v.vehicle_id} · ${TYPE_LABEL[v.vehicle_type]}`}</title>
            <rect x={x - 8} y={y - 8} width={16} height={16} className={`chip chip-${v.vehicle_type.toLowerCase()}`} />
            <text x={x} y={y} className="chip-text">
              {CHIP_LETTER[v.vehicle_type]}
            </text>
          </g>
        );
      })}
      {Array.from({ length: ghosts }, (_, i) => {
        const [x, y] = at(d, 16 + (shown.length + i) * 19, -22);
        return <rect key={`ghost${i}`} x={x - 8} y={y - 8} width={16} height={16} className="chip chip-ghost" />;
      })}
      {overflow > 0 && (
        <text x={at(d, 16 + MAX_CHIPS * 19, -22)[0]} y={at(d, 16 + MAX_CHIPS * 19, -22)[1]} className="chip-more">
          +{overflow}
        </text>
      )}

      <text x={qx} y={qy - 6} className="arm-name">
        {d}
      </text>
      <text x={qx} y={qy + 7} className="arm-queue">
        Q {j.queues[d] ?? 0}
        {pending > 0 ? ` +${pending}` : ''}
      </text>

      {mismatch && <rect {...box(at(d, -2, 48), at(d, 48, 86))} className="mismatch" />}
      <Head d={d} across={58} light={want} label="CMD" anchor={anchor} />
      <Head d={d} across={76} light={got} label="FLD" anchor={anchor} />
    </g>
  );
}

function Head({ d, across, light, label, anchor }: { d: Direction; across: number; light: Light | undefined; label: string; anchor: Anchor }) {
  // Read like a real head whatever the arm: red on top for vertical heads, on the left for horizontal ones.
  const slots = [10, 23, 36].map((a) => at(d, a, across)).sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  const lamps = (['RED', 'YELLOW', 'GREEN'] as const).map((l, i) => [l, slots[i]!] as const);
  const [lx, ly] = at(d, 53, across);
  const [ux, uy] = at(d, 23, across);
  return (
    <g>
      <title>{`${DIR_SHORT[d]} ${label}: ${light ?? 'unknown'}`}</title>
      <rect {...box(at(d, 2, across - 8), at(d, 44, across + 8))} className="head" />
      {lamps.map(([l, [x, y]]) => (
        <circle key={l} cx={x} cy={y} r={5.2} className={light === l ? `lamp lamp-${l.toLowerCase()}` : 'lamp lamp-off'} />
      ))}
      {!light && (
        <text x={ux} y={uy} className="lamp-unknown">
          ?
        </text>
      )}
      <text x={lx} y={ly} className="head-label" textAnchor={anchor}>
        {label}
      </text>
    </g>
  );
}

function Closed({ d }: { d: Direction }) {
  const [tx, ty] = at(d, 36, 0);
  return (
    <g>
      <rect {...box(at(d, 0, -H), at(d, 8, H))} fill="url(#hatch)" />
      <text x={tx} y={ty} className="arm-closed">
        NO APPROACH
      </text>
    </g>
  );
}

function Centre({ j }: { j: JunctionView }) {
  const { state } = useConsole();
  const now = useNow(200);
  const pending = j.controller.pending_command;

  // Clearance stages count down to their fixed hold; otherwise show how long the stage has lasted.
  let timer = '';
  let caption = '';
  if (j.stage) {
    const left = remainingMs(j.stage.hold_until, now, state.skewMs);
    if (j.stage.aspect !== 'GREEN' && left > 0) {
      timer = seconds(left);
      caption = j.stage.aspect === 'YELLOW' ? 'clearing' : 'all-red hold';
    } else {
      timer = seconds(elapsedMs(j.stage.since, now, state.skewMs));
      caption = j.stage.aspect === 'GREEN' ? 'green for' : 'idle for';
    }
  }

  return (
    <g>
      <text x={C} y={C - 16} className="centre-state">
        {pretty(j.actual_state)}
      </text>
      {timer && (
        <text x={C} y={C + 2} className="centre-timer">
          {timer}
        </text>
      )}
      <text x={C} y={C + 20} className={pending ? 'centre-pending' : 'centre-caption'}>
        {pending ? `→ ${pretty(pending.target)}` : caption}
      </text>
    </g>
  );
}

function Aspect({ light }: { light: Light | undefined }) {
  return (
    <span className="aspect">
      <span className={`aspect-dot ${light ? `lamp-${light.toLowerCase()}` : 'lamp-off'}`} aria-hidden />
      {light ?? 'UNKNOWN'}
    </span>
  );
}
