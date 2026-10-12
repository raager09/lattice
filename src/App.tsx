import { isSupportedBrowser } from './files/index.ts';
import { useModsync } from './state/controller.tsx';
import { Banner } from './ui/Banner.tsx';
import { Idle } from './ui/Idle.tsx';
import { ScanGrid } from './ui/ScanGrid.tsx';
import { Toolbar } from './ui/Toolbar.tsx';
import { TopBar } from './ui/TopBar.tsx';
import { Unsupported } from './ui/Unsupported.tsx';
import { usePickers } from './ui/usePickers.tsx';

export default function App() {
  return (
    <>
      <TopBar />
      {isSupportedBrowser() ? <Screens /> : <Unsupported />}
    </>
  );
}

function Screens() {
  const { state } = useModsync();
  const pickers = usePickers();
  return (
    <div data-phase={state.phase}>
      <Banner onRetry={pickers.retry} />
      {state.phase === 'idle' && <Idle onChooseFolder={pickers.chooseFolder} onChooseFiles={pickers.chooseFiles} />}
      {state.phase !== 'idle' && <Toolbar />}
      {(state.phase === 'scanning' || state.phase === 'review') && <ScanGrid />}
      {pickers.inputs}
    </div>
  );
}
