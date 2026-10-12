import { APP_NAME } from '../brand.ts';
import { useLattice } from '../state/controller.tsx';
import buttons from './buttons.module.css';
import styles from './UpdateBar.module.css';

/** Shown when the browser refused write access; Grant Access asks again and resumes the action. */
export function GrantAccess() {
  const { actions } = useLattice();
  return (
    <div className={`${styles.bar} ${styles.prompt}`}>
      <p>{APP_NAME} needs permission to change files in this folder.</p>
      <button type="button" className={buttons.primary} onClick={actions.grantAccess}>Grant Access</button>
    </div>
  );
}
