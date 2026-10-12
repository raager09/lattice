import { APP_NAME } from '../brand.ts';
import styles from './TopBar.module.css';

export function TopBar() {
  return (
    <header className={styles.top}>
      <span className={styles.logo} translate="no">
        <span className={styles.grass} aria-hidden="true" />
        {APP_NAME}
      </span>
    </header>
  );
}
