import { AuditLog } from './components/AuditLog';
import { Banners } from './components/Banners';
import { BootScreen } from './components/BootScreen';
import { ControllerPanel } from './components/ControllerPanel';
import { Intersection } from './components/Intersection';
import { OperatorPanel } from './components/OperatorPanel';
import { StatePanel } from './components/StatePanel';
import { StressTest } from './components/StressTest';
import { TopBar } from './components/TopBar';
import { TrafficPanel } from './components/TrafficPanel';
import { WaitingPanel } from './components/WaitingPanel';
import { ConsoleProvider, useConsole, useSelectedJunction } from './state/ConsoleProvider';

export function App() {
  return (
    <ConsoleProvider>
      <Console />
    </ConsoleProvider>
  );
}

function Console() {
  const { state } = useConsole();
  const junction = useSelectedJunction();

  return (
    <div className="console">
      <TopBar onNewJunction={() => undefined} />
      <Banners />
      {state.boot !== 'ready' ? (
        <BootScreen />
      ) : !junction ? (
        <div className="empty">{state.order.length === 0 ? 'No junctions configured yet.' : 'Loading junction…'}</div>
      ) : (
        <main className="layout" key={junction.id}>
          <div className="area-view">
            <Intersection junction={junction} />
            <div className="area-view-side">
              <StatePanel junction={junction} />
              <WaitingPanel junction={junction} />
            </div>
          </div>
          <div className="area-controls">
            <StressTest junction={junction} />
            <TrafficPanel junction={junction} />
            <OperatorPanel junction={junction} />
            <ControllerPanel junction={junction} />
          </div>
          <div className="area-audit">
            <AuditLog junction={junction} />
          </div>
        </main>
      )}
    </div>
  );
}
