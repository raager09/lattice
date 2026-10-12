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
 * `.lattice-backup`).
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

/** Whether dropping a folder works here: as a handle (Chromium) or a directory entry (Firefox, Safari). */
export function canDropFolders(
  item: { prototype: object } | undefined = typeof DataTransferItem === 'undefined' ? undefined : DataTransferItem,
): boolean {
  return item !== undefined && ('getAsFileSystemHandle' in item.prototype || 'webkitGetAsEntry' in item.prototype);
}

/** The top-level mod jars of a dropped directory entry. readEntries answers in batches until an empty one. */
async function jarsInDirectory(dir: FileSystemDirectoryEntry): Promise<File[]> {
  const reader = dir.createReader();
  const entries: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    entries.push(...batch);
  }
  const jars = entries.filter((e): e is FileSystemFileEntry => e.isFile && isModJarName(e.name));
  return Promise.all(jars.map((e) => new Promise<File>((resolve, reject) => e.file(resolve, reject))));
}

export async function folderFromDrop(dt: DataTransfer): Promise<FolderAccess | null> {
  // DataTransfer items become unusable once the event handler returns, so
  // capture everything synchronously before the first await.
  const item = dt.items[0];
  const handlePromise = item?.getAsFileSystemHandle?.();
  // Without handles (Firefox, Safari) a dropped directory is still readable as an entry, read-only.
  const entry = handlePromise ? null : (item?.webkitGetAsEntry?.() ?? null);
  const files = Array.from(dt.files);

  const handle = await handlePromise;
  if (handle && handle.kind === 'directory') {
    return createFsAccessFolder(handle as FileSystemDirectoryHandle);
  }
  if (entry?.isDirectory) {
    const jars = await jarsInDirectory(entry as FileSystemDirectoryEntry);
    return jars.length > 0 ? createFallbackFolder(jars, entry.name) : null;
  }
  const jars = files.filter((f) => isModJarName(f.name));
  if (jars.length === 0) return null;
  return createFallbackFolder(jars, 'dropped files');
}
