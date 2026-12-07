import { apiLabel } from '../api/client';
import { seconds, useNow } from '../lib/time';
import { useConsole, useSelectedJunction } from '../state/ConsoleProvider';
import { isStale, type BannerLevel } from '../state/store';

interface Item {
  key: string;
  level: BannerLevel;
  title: string;
  text: string;
  onDismiss?: () => void;
}

/**
 * Conditions (link down, junction faulted, emergency) are derived from state and clear themselves.
 * Action results (rejections, unreachable API) come from the store and can be dismissed.
 */
export function Banners() {
  const { state, actions } = useConsole();
  const j = useSelectedJunction();
  const now = useNow(1_000);
  const items: Item[] = [];

  if (state.boot === 'ready' && isStale(state) && (state.link !== 'connecting' || state.bootError !== null)) {
    const offline = state.link === 'down' || state.bootError !== null;
    const age = state.lastUpdateAt ? `as of ${seconds(now - state.lastUpdateAt)} ago` : 'not loaded yet';
    items.push({
      key: 'link',
      level: offline ? 'alarm' : 'warn',
      title: offline ? 'Backend offline' : 'Live link interrupted',
      text: `${state.bootError ?? `No live updates from ${apiLabel}`}. Reconnecting automatically; the state shown is ${age} and may be stale.`,
    });
  }

  if (j && (j.mode === 'FAIL_SAFE' || j.mode === 'DEGRADED')) {
    const next = j.recovering
      ? 'Recovery in progress: waiting for a confirmed all-red.'
      : j.controller.status === 'OFFLINE'
        ? 'The controller is offline; recovery is possible once it reports back.'
        : 'Recover with "Return to automatic" in the operator panel.';
    items.push({
      key: 'fault',
      level: j.mode === 'FAIL_SAFE' ? 'alarm' : 'warn',
      title: `${j.name}: ${j.mode.replace('_', ' ')}`,
      text: `${j.fault ? `${j.fault.code}: ${j.fault.message}. ` : ''}${next}`,
    });
  }

  if (j?.mode === 'EMERGENCY' && j.emergency) {
    items.push({
      key: 'emergency',
      level: 'warn',
      title: 'Emergency preemption',
      text: `${j.emergency.vehicle_id} approaching from ${j.emergency.direction}; ${j.emergency.phase} gets green after clearance. Manual requests are refused until it has cleared; clear it from the waiting list once it is through.`,
    });
  }

  for (const b of state.banners) {
    items.push({ key: `b${b.id}`, level: b.level, title: b.title, text: b.text, onDismiss: () => actions.dismiss(b.id) });
  }

  if (items.length === 0) return null;
  return (
    <div className="banners" role="status" aria-live="polite">
      {items.map((item) => (
        <div key={item.key} className={`banner banner-${item.level}`}>
          <strong className="banner-title">{item.title}</strong>
          <span className="banner-text">{item.text}</span>
          {item.onDismiss && (
            <button type="button" className="banner-close" onClick={item.onDismiss} aria-label="Dismiss">
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
