import { VList } from 'virtua';
import type { ResolvedMod } from '../sources/types.ts';
import { useModsync } from '../state/controller.tsx';
import { selectUpdatePlan } from '../state/store.ts';
import styles from './ModTable.module.css';
import { ModRow } from './ModRow.tsx';

const VIRTUALIZE_ABOVE = 50;
const STAGGER_MS = 90;
const STAGGER_ROWS = 20;

export function ModTable({ mods, stagger }: { mods: ResolvedMod[]; stagger: boolean }) {
  const { state, actions } = useModsync();
  const disabling = new Set(selectUpdatePlan(state).disable.map((j) => j.id));
  const virtual = mods.length > VIRTUALIZE_ABOVE;

  if (mods.length === 0) return <p className={styles.empty}>No mods here.</p>;

  const rows = mods.map((m, i) => (
    <ModRow
      key={m.jar.id}
      mod={m}
      selected={state.selected[m.jar.id] === true}
      locked={state.phase !== 'review'}
      disabling={disabling.has(m.jar.id)}
      kept={m.duplicateKey !== null && state.keep[m.duplicateKey] === m.jar.id}
      delayMs={stagger && !virtual ? Math.min(i, STAGGER_ROWS - 1) * STAGGER_MS : 0}
      onToggle={actions.toggle}
      onKeep={actions.keep}
    />
  ));
  return virtual ? <VList className={styles.list}>{rows}</VList> : <div>{rows}</div>;
}
