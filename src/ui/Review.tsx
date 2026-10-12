import { useEffect, useState } from 'react';
import { useModsync } from '../state/controller.tsx';
import { filterByTab, selectCounts, selectUpdatePlan, type Tab } from '../state/store.ts';
import { Done } from './Done.tsx';
import { GrantAccess } from './GrantAccess.tsx';
import { ModTable, planProgress } from './ModTable.tsx';
import styles from './Review.module.css';
import { ScanGrid } from './ScanGrid.tsx';
import { SummaryStrip } from './SummaryStrip.tsx';
import { readTab, writeTab } from './tab-url.ts';
import bar from './UpdateBar.module.css';
import { UpdateBar } from './UpdateBar.tsx';
import { noun } from './format.ts';
import { GRID_COLS, waveDelay } from './wave.ts';

const WAVE_TAIL_MS = 680;   // the last block's pop-in
const HOLD_MS = 2100;       // the finished grid stays up this long
const GRID_FADE_MS = 700;   // grid fade (480) and shrink (640) plus a beat
const REDUCED_FADE_MS = 200;

type Stage = 'grid' | 'collapsing' | 'listed';

const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function waveDuration(count: number): number {
  let max = 0;
  for (let i = 0; i < count; i++) max = Math.max(max, waveDelay(i, GRID_COLS));
  return max + WAVE_TAIL_MS;
}

/** Scan grid, then (after the wave settles) the summary strip and the mod list. Remounted per run. */
function ReviewRun({ tab, onTab, staggered }: { tab: Tab; onTab(t: Tab): void; staggered: boolean }) {
  const { state } = useModsync();
  const [stage, setStage] = useState<Stage>('grid');
  const resolved = state.mods !== null;

  useEffect(() => {
    if (!resolved) return;
    const reduced = prefersReducedMotion();
    const collapse = reduced ? HOLD_MS : waveDuration(state.order.length) + HOLD_MS;
    const fade = reduced ? REDUCED_FADE_MS : GRID_FADE_MS;
    let list: ReturnType<typeof setTimeout>;
    const collapsing = setTimeout(() => {
      setStage('collapsing');
      list = setTimeout(() => setStage('listed'), fade);
    }, collapse);
    return () => { clearTimeout(collapsing); clearTimeout(list); };
  }, [resolved, state.order.length]);

  const mods = state.mods ?? [];
  const disabled = selectUpdatePlan(state).disable.length;
  const progress = planProgress(state);
  const bars = Object.fromEntries(Object.entries(progress).map(([id, p]) => [id, p === 'done' ? 'done' : 'pending'] as const));

  return (
    <>
      <div className={styles.stage}>
        {stage !== 'listed' && (
          <div className={stage === 'collapsing' ? `${styles.gridwrap} ${styles.collapsed}` : styles.gridwrap}>
            <ScanGrid />
          </div>
        )}
        {stage !== 'grid' && (
          <div className={styles.stripwrap}>
            <SummaryStrip mods={mods} counts={selectCounts(state)} tab={tab} onTab={onTab} progress={bars} />
          </div>
        )}
      </div>
      {stage === 'listed' && <ModTable mods={filterByTab(mods, tab)} stagger={staggered} />}
      {stage === 'listed' && disabled > 0 && state.phase === 'review' && (
        <p className={styles.footer} data-testid="disable-note">{noun(disabled, 'mod', 'mods')} will be disabled</p>
      )}
      {stage === 'listed' && (
        <div className={bar.dock}>
          {state.needsPermission && <GrantAccess />}
          {state.phase === 'done' ? <Done /> : <UpdateBar />}
        </div>
      )}
    </>
  );
}

export function Review() {
  const { state } = useModsync();
  const [tab, setTab] = useState<Tab>(() => readTab(location.search));
  // Only the first listing staggers; switching tabs shouldn't replay it.
  const [staggered, setStaggered] = useState(true);

  const onTab = (next: Tab) => {
    setTab(next);
    setStaggered(false);
    writeTab(next);
  };

  return <ReviewRun key={state.runId} tab={tab} onTab={onTab} staggered={staggered} />;
}
