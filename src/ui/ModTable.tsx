import { VList } from 'virtua';
import type { JarId, ResolvedMod } from '../sources/types.ts';
import { useLattice } from '../state/controller.tsx';
import { selectUpdatePlan, type State } from '../state/store.ts';
import styles from './ModTable.module.css';
import { ModRow, type RowProgress } from './ModRow.tsx';

const VIRTUALIZE_ABOVE = 50;
const STAGGER_MS = 90;
const STAGGER_ROWS = 20;

/** Each planned jar's progress while an update runs or after it ran; empty otherwise. */
export function planProgress(state: State): Record<JarId, RowProgress> {
  if (state.phase !== 'updating' && state.phase !== 'done') return {};
  const plan = selectUpdatePlan(state);
  const ids = [...plan.updates.map((u) => u.jar.id), ...plan.disable.map((j) => j.id)];
  return Object.fromEntries(ids.map((id) => [id, state.progress[id] ?? 'queued']));
}

export function ModTable({ mods, stagger }: { mods: ResolvedMod[]; stagger: boolean }) {
  const { state, actions } = useLattice();
  const disabling = new Set(selectUpdatePlan(state).disable.map((j) => j.id));
  const progress = planProgress(state);
  // Retry continues the run's backup session, which only a writable folder has.
  const onRetry = state.phase === 'done' && state.folder?.writable ? actions.retry : null;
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
      progress={progress[m.jar.id] ?? null}
      delayMs={stagger && !virtual ? Math.min(i, STAGGER_ROWS - 1) * STAGGER_MS : 0}
      onToggle={actions.toggle}
      onKeep={actions.keep}
      onRetry={onRetry}
    />
  ));
  return virtual ? <VList className={styles.list}>{rows}</VList> : <div>{rows}</div>;
}
