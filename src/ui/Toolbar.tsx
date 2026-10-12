import { useModsync } from '../state/controller.tsx';
import type { Loader } from '../sources/types.ts';
import { LOADERS, loaderLabel, versionOptions } from './format.ts';
import styles from './Toolbar.module.css';

const MIXED_HINT = 'Fewer than 80% of mods agree on the loader or Minecraft version. Check both menus.';

export function Toolbar() {
  const { state, actions } = useModsync();
  const { env, target, folder, versions, showSnapshots } = state;
  const locked = state.phase === 'updating';

  return (
    <div className={styles.bar}>
      <span className={styles.folder} translate="no">{folder?.name}</span>
      {env && target && (
        <>
          <select
            className={styles.select}
            aria-label="Loader"
            value={target.loader}
            disabled={locked}
            onChange={(e) => actions.setTarget({ ...target, loader: e.target.value as Loader })}
          >
            {LOADERS.map((l) => <option key={l} value={l}>{loaderLabel(l)}</option>)}
          </select>
          <select
            className={styles.select}
            aria-label="Current version"
            value={env.minecraft}
            disabled={locked}
            onChange={(e) => actions.setCurrent(e.target.value)}
          >
            {versionOptions(versions, showSnapshots, env.minecraft).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <span className={styles.arrow} aria-hidden="true">→</span>
          <select
            className={styles.select}
            aria-label="Target version"
            value={target.minecraft}
            disabled={locked}
            onChange={(e) => actions.setTarget({ ...target, minecraft: e.target.value })}
          >
            {versionOptions(versions, showSnapshots, target.minecraft).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          {env.mixed && <span className={styles.chip} title={MIXED_HINT}>Mixed Folder</span>}
          <span className={styles.spacer} />
          <label className={styles.check}>
            <input type="checkbox" checked={showSnapshots} disabled={locked} onChange={actions.toggleSnapshots} />
            Show Snapshots
          </label>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={target.channel === 'all'}
              disabled={locked}
              onChange={(e) => actions.setTarget({ ...target, channel: e.target.checked ? 'all' : 'release' })}
            />
            Include Beta and Alpha
          </label>
        </>
      )}
    </div>
  );
}
