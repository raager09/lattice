import { useLattice } from '../state/controller.tsx';
import buttons from './buttons.module.css';
import styles from './Banner.module.css';
import { noun } from './format.ts';

const CF_FAILED = 'CurseForge unavailable, showing Modrinth only.';

/** App-level notices under the top bar. The live region is always mounted so changes are announced. */
export function Banner({ onRetry }: { onRetry(): void }) {
  const { state } = useLattice();
  return (
    <div role="status" className={styles.stack}>
      {state.cf === 'failed' && <p className={styles.notice}>{CF_FAILED}</p>}
      {state.restored !== null && (
        <p className={styles.notice}>Restored {noun(state.restored, 'file', 'files')} from the last update.</p>
      )}
      {state.error && (
        <div className={`${styles.notice} ${styles.error}`}>
          <p className={styles.message}>{state.error}</p>
          <button type="button" className={buttons.secondary} onClick={onRetry}>Try Again</button>
        </div>
      )}
    </div>
  );
}
