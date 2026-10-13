import { Analytics } from '@vercel/analytics/react';
import { isSupportedBrowser } from './files/index.ts';
import { RESTORE_FAILED, UPDATE_FAILED, useLattice } from './state/controller.tsx';
import { Banner } from './ui/Banner.tsx';
import { Idle } from './ui/Idle.tsx';
import { Review } from './ui/Review.tsx';
import { Toolbar } from './ui/Toolbar.tsx';
import { TopBar } from './ui/TopBar.tsx';
import { Unsupported } from './ui/Unsupported.tsx';
import { usePickers } from './ui/usePickers.tsx';

export default function App() {
  return (
    <>
      <TopBar />
      {isSupportedBrowser() ? <Screens /> : <Unsupported />}
      <Analytics />
    </>
  );
}

function Screens() {
  const { state, actions } = useLattice();
  const pickers = usePickers();
  // Try Again repeats what failed: a failed update or restore runs again on the open folder;
  // anything else (opening, scanning, looking up) goes back through the last picker.
  const retry = () => {
    if (state.error === UPDATE_FAILED) actions.update();
    else if (state.error === RESTORE_FAILED) actions.restore();
    else pickers.retry();
  };
  return (
    <div data-phase={state.phase}>
      <Banner onRetry={retry} />
      {state.phase === 'idle' && <Idle onChooseFolder={pickers.chooseFolder} onChooseFiles={pickers.chooseFiles} />}
      {state.phase !== 'idle' && <Toolbar />}
      {state.phase !== 'idle' && <Review />}
      {pickers.inputs}
    </div>
  );
}
