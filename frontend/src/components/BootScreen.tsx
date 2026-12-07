import { apiLabel, usesDevProxy } from '../api/client';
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
              Retrying every 5 s (attempt {state.bootAttempts}).{' '}
              {usesDevProxy ? (
                <>
                  Is the backend running? Start it in a second terminal with{' '}
                  <span className="mono">cd backend &amp;&amp; npm run dev</span>; this screen connects by itself.
                </>
              ) : (
                'A free-tier backend that has been idle can take about a minute to wake up.'
              )}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
