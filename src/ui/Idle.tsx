import { useState, type DragEvent } from 'react';
import { canDropFolders } from '../files/index.ts';
import { useLattice } from '../state/controller.tsx';
import buttons from './buttons.module.css';
import styles from './Idle.module.css';

const EMPTY_FOLDER = 'No .jar files in this folder. Choose the mods folder inside your Minecraft instance.';

interface IdleProps {
  onChooseFolder(): void;
  onChooseFiles(): void;
}

export function Idle({ onChooseFolder, onChooseFiles }: IdleProps) {
  const { state } = useLattice();
  return (
    <main className={styles.idle}>
      <div>
        <h1 className={styles.heading}>Update your Minecraft mods</h1>
        <p className={styles.lede}>
          Pick your <span className={styles.mono}>mods</span> folder to see which mods have newer builds on
          Modrinth and CurseForge.
        </p>
        <div className={styles.actions}>
          <button type="button" className={buttons.primary} onClick={onChooseFolder}>Choose Mods Folder</button>
          <button type="button" className={buttons.secondary} onClick={onChooseFiles}>Drop .jar Files</button>
        </div>
        <p role="status" className={styles.empty}>{state.emptyFolder ? EMPTY_FOLDER : null}</p>
        <p className={styles.fine}>Your jars never leave this computer. Only file fingerprints are sent.</p>
      </div>
      <DropZone />
    </main>
  );
}

function DropZone() {
  const { actions } = useLattice();
  const [over, setOver] = useState(false);

  function dragOver(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setOver(true);
  }

  function dragLeave(e: DragEvent<HTMLDivElement>): void {
    // Moving onto the label is not leaving.
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
  }

  function drop(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setOver(false);
    actions.drop(e.dataTransfer);
  }

  return (
    <div className={styles.drop} data-over={over || undefined} onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
      <span className={styles.mono}>{canDropFolders() ? 'Drop your mods folder here' : 'Drop your .jar files here'}</span>
    </div>
  );
}
