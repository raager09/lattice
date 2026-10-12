import type { JarId, ResolvedMod } from '../sources/types.ts';
import type { Tab } from '../state/store.ts';
import { formatCount } from './format.ts';
import styles from './SummaryStrip.module.css';
import { statusClass } from './wave.ts';

const MINI_COLS = 42;
const TABS: { tab: Tab; label: string; tone?: 'g' | 'y' }[] = [
  { tab: 'all', label: 'All' },
  { tab: 'updates', label: 'Updates', tone: 'g' },
  { tab: 'not-ported', label: 'Not ported', tone: 'y' },
  { tab: 'current', label: 'Current' },
  { tab: 'unknown', label: 'Unknown' },
];

interface Props {
  mods: ResolvedMod[];
  counts: Record<Tab, number>;
  tab: Tab;
  onTab(tab: Tab): void;
  /** Planned jars during and after an update: their bars dim until each one finishes. */
  progress: Record<JarId, 'pending' | 'done'>;
}

export function SummaryStrip({ mods, counts, tab, onTab, progress }: Props) {
  return (
    <div className={styles.strip} data-testid="summary-strip">
      <div className={styles.mini} aria-hidden="true" style={{ gridTemplateColumns: `repeat(${Math.min(mods.length, MINI_COLS)}, 6px)` }}>
        {mods.map((m) => (
          <span key={m.jar.id} data-bar={m.jar.id} data-progress={progress[m.jar.id]} className={styles[statusClass(m.status)]} />
        ))}
      </div>
      <nav className={styles.tabs} aria-label="Filter mods">
        {TABS.map(({ tab: t, label, tone }) => (
          <button
            key={t}
            type="button"
            className={styles.tab}
            aria-pressed={tab === t}
            onClick={() => onTab(t)}
          >
            {label}{' '}
            <em className={tone ? styles[tone] : undefined}>{formatCount(counts[t])}</em>
          </button>
        ))}
      </nav>
    </div>
  );
}
