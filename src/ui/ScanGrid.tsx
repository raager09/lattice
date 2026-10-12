import { useEffect, useState, type CSSProperties } from 'react';
import type { Status } from '../sources/types.ts';
import { useLattice } from '../state/controller.tsx';
import type { BlockState } from '../state/store.ts';
import { formatCount } from './format.ts';
import styles from './ScanGrid.module.css';
import { scanStatusLine, startsSweepFade, statusClass, waveDelay } from './wave.ts';

const SWEEP_FADE_MS = 320;

function Block({ id, index, block, status }: { id: string; index: number; block: BlockState; status: Status | null }) {
  // Derived in the same render as the block change, so the sweep never loses its animation for a frame.
  const [prev, setPrev] = useState(block);
  const [fading, setFading] = useState(false);
  if (prev !== block) {
    setPrev(block);
    setFading(startsSweepFade(prev, block));
  }
  useEffect(() => {
    if (!fading) return;
    const t = setTimeout(() => setFading(false), SWEEP_FADE_MS);
    return () => clearTimeout(t);
  }, [fading]);

  const cls = [
    styles.b,
    block === 'hashing' ? styles.hashing : '',
    block === 'hashed' ? styles.hashed : '',
    fading ? styles.fading : '',
    status ? `${styles[statusClass(status)]} ${styles.done}` : '',
  ].join(' ');

  return (
    <div
      className={cls}
      data-block={id}
      data-status={status ? statusClass(status) : undefined}
      style={status ? ({ '--d': `${waveDelay(index)}ms` } as CSSProperties) : undefined}
    >
      <span className={styles.stone} />
      <span className={styles.sweep} data-layer="sweep" />
      <span className={styles.f} />
    </div>
  );
}

export function ScanGrid() {
  const { state } = useLattice();
  const statuses = new Map(state.mods?.map((m) => [m.jar.id, m.status]));
  const hashed = state.order.filter((id) => state.blocks[id] === 'hashed').length;

  return (
    <section className={styles.scan} key={state.runId}>
      <div className={styles.head}>
        <span className={styles.count} data-testid="scan-count">
          SCANNED <i>{formatCount(hashed)}</i>/{formatCount(state.order.length)}
        </span>
        <span className={styles.phase} aria-live="polite" data-testid="scan-status">{scanStatusLine(state)}</span>
      </div>
      <div className={styles.grid} aria-hidden="true">
        {state.order.map((id, i) => (
          <Block key={id} id={id} index={i} block={state.blocks[id] ?? 'queued'} status={statuses.get(id) ?? null} />
        ))}
      </div>
    </section>
  );
}
