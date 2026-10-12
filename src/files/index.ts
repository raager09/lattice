import { createFsAccessFolder } from './fs-access.ts';
import { createFallbackFolder } from './fallback.ts';

export type RelPath = string[];

export class ReadOnlyFolderError extends Error {
  constructor(message = 'This folder is read-only') {
    super(message);
    this.name = 'ReadOnlyFolderError';
  }
}

export interface FolderAccess {
  readonly name: string;
  readonly writable: boolean;
  /** Top level only, filtered by isModJarName. */
  listJars(): Promise<File[]>;
  read(path: RelPath): Promise<File | null>;
  /** Creates parent dirs, overwrites. */
  write(path: RelPath, data: Blob): Promise<void>;
  /** No-op if missing; recursive for dirs. */
  remove(path: RelPath): Promise<void>;
  /** [] if missing. */
  list(path: RelPath): Promise<{ name: string; kind: 'file' | 'directory' }[]>;
  /** Query, then request; the fallback always resolves true. */
  ensurePermission(): Promise<boolean>;
}

export function isModJarName(name: string): boolean {
  return name.length > '.jar'.length && name.toLowerCase().endsWith('.jar');
}

/**
 * A plain top-level mod jar name that is safe to write, remove or restore: no path
 * separators, NUL or control characters, and no leading dot (so never `.`, `..` or
 * `.modsync-backup`).
 */
export function isSafeJarName(name: string): boolean {
  return isModJarName(name) && !name.startsWith('.') && !/[/\\\x00-\x1f\x7f]/.test(name);
}

export function supportsFsAccess(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export function isSupportedBrowser(): boolean {
  return (
    typeof Worker !== 'undefined' &&
    !!globalThis.crypto?.subtle &&
    typeof Blob.prototype.arrayBuffer === 'function'
  );
}

/** Resolves null when the user cancels the picker. */
export async function pickFolder(): Promise<FolderAccess | null> {
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'mods' });
    return createFsAccessFolder(handle);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
}

export async function folderFromDrop(dt: DataTransfer): Promise<FolderAccess | null> {
  // DataTransfer items become unusable once the event handler returns, so
  // capture everything synchronously before the first await.
  const handlePromise = dt.items[0]?.getAsFileSystemHandle?.();
  const files = Array.from(dt.files);

  const handle = await handlePromise;
  if (handle && handle.kind === 'directory') {
    return createFsAccessFolder(handle as FileSystemDirectoryHandle);
  }
  const jars = files.filter((f) => isModJarName(f.name));
  if (jars.length === 0) return null;
  return createFallbackFolder(jars, 'dropped files');
}
