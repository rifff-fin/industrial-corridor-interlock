import { apiLabel } from '../api/client';
import { useConsole } from '../state/ConsoleProvider';

export function BootScreen() {
  const { state } = useConsole();
  const failed = state.boot === 'failed';

  return (
    <div className="boot">
      <div className={`boot-box${failed ? ' is-failed' : ''}`}>
        <div className="boot-title">{failed ? 'API NOT REACHABLE' : 'CONNECTING'}</div>
        <p>
          {failed ? 'Cannot reach' : 'Loading junctions from'} the interlock API at <span className="mono">{apiLabel}</span>
          <span className="cursor" aria-hidden />
        </p>
        {failed && (
          <>
            <p className="mono boot-error">{state.bootError}</p>
            <p>
              Retrying every 5 s (attempt {state.bootAttempts}). A free-tier backend that has been idle can take
              about a minute to wake up.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
