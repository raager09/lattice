import { useModsync } from '../state/controller.tsx';
import { isMigration, selectUpdatePlan } from '../state/store.ts';
import { BACKUP_DIR } from '../update/backup.ts';
import buttons from './buttons.module.css';
import { planLabel } from './format.ts';
import styles from './UpdateBar.module.css';

/** The review footer: where backups go, the migration option, Restore and the primary Update button. */
export function UpdateBar() {
  const { state, actions } = useModsync();
  const plan = selectUpdatePlan(state);
  const updating = state.phase === 'updating';
  const writable = state.folder?.writable === true;
  const empty = plan.updates.length + plan.disable.length === 0;

  return (
    <div className={styles.bar} data-testid="update-bar">
      <div className={styles.info}>
        {writable ? (
          <p>Backups go to <span className={styles.path} translate="no">{state.folder?.name}/{BACKUP_DIR}/</span></p>
        ) : (
          <p>Updated mods download as a .zip</p>
        )}
        {isMigration(state) && (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={state.disableNotPorted}
              disabled={updating}
              onChange={(e) => actions.setDisableNotPorted(e.target.checked)}
            />
            Disable mods that aren't ported
          </label>
        )}
      </div>
      <div className={styles.actions}>
        {writable && state.hasBackup && !updating && (
          <button type="button" className={buttons.secondary} onClick={actions.restore}>Restore Previous Versions</button>
        )}
        <button type="button" className={buttons.primary} disabled={updating || empty} onClick={actions.update}>
          {updating ? 'Updating…' : planLabel(plan.updates.length, plan.disable.length)}
        </button>
      </div>
    </div>
  );
}
