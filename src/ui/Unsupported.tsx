import styles from './Unsupported.module.css';

export function Unsupported() {
  return (
    <main className={styles.page}>
      <h1 className={styles.heading}>This browser isn't supported</h1>
      <p className={styles.text}>Use a current version of Chrome, Edge, Firefox or Safari.</p>
    </main>
  );
}
