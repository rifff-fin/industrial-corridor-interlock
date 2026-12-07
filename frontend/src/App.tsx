import { Banners } from './components/Banners';
import { BootScreen } from './components/BootScreen';
import { TopBar } from './components/TopBar';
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
          <div className="empty">{junction.name}</div>
        </main>
      )}
    </div>
  );
}
