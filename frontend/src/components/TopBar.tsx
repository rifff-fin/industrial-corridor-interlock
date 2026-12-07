import { MODE_SEVERITY } from '../lib/labels';
import { clockTime, useNow } from '../lib/time';
import { useConsole } from '../state/ConsoleProvider';

const LINK_TEXT = {
  connecting: 'CONNECTING',
  live: 'LIVE',
  reconnecting: 'RECONNECTING',
  down: 'LINK DOWN',
} as const;

export function TopBar({ onNewJunction }: { onNewJunction(): void }) {
  const { state, actions } = useConsole();
  const now = useNow(1_000);
  const link = state.boot === 'ready' ? state.link : state.boot === 'failed' ? 'down' : 'connecting';

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">INTERLOCK</span>
        <span className="brand-sub">Corridor operator console</span>
      </div>

      <nav className="jtabs" aria-label="Junctions">
        {state.order.map((id) => {
          const j = state.junctions[id]!;
          const active = id === state.selected;
          return (
            <button
              key={id}
              type="button"
              className={`jtab${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              title={`${j.name} (${j.id})`}
              onClick={() => actions.select(id)}
            >
              <span className="jtab-name">{j.name}</span>
              {j.mode !== 'AUTOMATIC' && <span className={`tag sev-${MODE_SEVERITY[j.mode]}`}>{j.mode.replace('_', ' ')}</span>}
            </button>
          );
        })}
        <button type="button" className="jtab jtab-add" onClick={onNewJunction} disabled={state.boot !== 'ready'}>
          + Junction
        </button>
      </nav>

      <div className="topbar-status">
        <span className={`link link-${link}`} title="Live update channel (Server-Sent Events)">
          <span className="link-dot" aria-hidden />
          {LINK_TEXT[link]}
        </span>
        <span className="mono topbar-clock" title="Server time">
          {clockTime(now + state.skewMs)}
        </span>
      </div>
    </header>
  );
}
