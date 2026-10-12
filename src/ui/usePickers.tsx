import { useRef, type ChangeEvent, type ReactNode } from 'react';
import { supportsFsAccess } from '../files/index.ts';
import { useLattice } from '../state/controller.tsx';

type PickerKind = 'folder' | 'files';

export interface Pickers {
  /** The folder picker, or a hidden `<input webkitdirectory>` without the File System Access API. */
  chooseFolder(): void;
  /** A hidden multi-file `.jar` input. */
  chooseFiles(): void;
  /** Re-opens whichever picker was used last. */
  retry(): void;
  /** The hidden inputs; render once. */
  inputs: ReactNode;
}

function folderName(files: File[]): string {
  return files[0]?.webkitRelativePath.split('/')[0] || 'mods';
}

/** Opens pickers from click handlers, so the browser sees a user gesture. */
export function usePickers(): Pickers {
  const { actions } = useLattice();
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const last = useRef<PickerKind>('folder');

  function open(kind: PickerKind): void {
    last.current = kind;
    if (kind === 'folder' && supportsFsAccess()) actions.pick();
    else (kind === 'folder' ? folderInput : filesInput).current?.click();
  }

  function picked(e: ChangeEvent<HTMLInputElement>, name: (files: File[]) => string): void {
    const files = Array.from(e.currentTarget.files ?? []);
    // Cleared so picking the same files again fires another change.
    e.currentTarget.value = '';
    actions.pickFiles(files, name(files));
  }

  const inputs = (
    <>
      <input
        ref={(el) => {
          folderInput.current = el;
          if (el) el.webkitdirectory = true;
        }}
        type="file"
        hidden
        onChange={(e) => picked(e, folderName)}
      />
      <input
        ref={filesInput}
        type="file"
        multiple
        accept=".jar"
        hidden
        onChange={(e) => picked(e, () => 'selected files')}
      />
    </>
  );

  return { chooseFolder: () => open('folder'), chooseFiles: () => open('files'), retry: () => open(last.current), inputs };
}
