import { useEffect, useState } from 'react';
import { useLattice } from '../state/controller.tsx';
import { isMigration } from '../state/store.ts';
import buttons from './buttons.module.css';
import { doneSummary, loaderLabel } from './format.ts';
import styles from './UpdateBar.module.css';

/** An object URL for `blob`, revoked when the blob changes or the component unmounts. */
function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl(null);
    };
  }, [blob]);
  return url;
}

/** The footer once an update has run: the summary, the loader note, and Restore or the zip. */
export function Done() {
  const { state, actions } = useLattice();
  const { result, zip, target } = state;
  const href = useObjectUrl(zip?.blob ?? null);
  if (!result) return null;

  return (
    <div className={styles.bar} data-testid="done">
      <div className={styles.info}>
        <p className={styles.summary}>{doneSummary(result)}</p>
        {isMigration(state) && target && (
          <p className={styles.note}>
            Install {loaderLabel(target.loader)} for Minecraft {target.minecraft} in your launcher before you play.
          </p>
        )}
        {zip && <p className={styles.note}>Replace your mods folder with the contents of this zip.</p>}
      </div>
      <div className={styles.actions}>
        {zip ? (
          href && (
            <a className={buttons.primary} href={href} download={zip.fileName}>
              Download Updated Folder (.zip)
            </a>
          )
        ) : (
          state.folder?.writable && state.hasBackup && (
            <button type="button" className={buttons.secondary} onClick={actions.restore}>Restore Previous Versions</button>
          )
        )}
      </div>
    </div>
  );
}
