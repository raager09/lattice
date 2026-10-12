import { isModJarName, type FolderAccess, type RelPath } from './index.ts';

function isMissing(err: unknown): boolean {
  return (
    err instanceof DOMException && (err.name === 'NotFoundError' || err.name === 'TypeMismatchError')
  );
}

/** Walks to the directory holding `path`'s last segment; null if missing. */
async function parentDir(
  root: FileSystemDirectoryHandle,
  path: RelPath,
  create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
  let dir = root;
  try {
    for (const segment of path.slice(0, -1)) {
      dir = await dir.getDirectoryHandle(segment, { create });
    }
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  return dir;
}

async function dirAt(
  root: FileSystemDirectoryHandle,
  path: RelPath,
): Promise<FileSystemDirectoryHandle | null> {
  let dir = root;
  try {
    for (const segment of path) dir = await dir.getDirectoryHandle(segment);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  return dir;
}

export function createFsAccessFolder(handle: FileSystemDirectoryHandle): FolderAccess {
  return {
    name: handle.name,
    writable: true,

    async listJars() {
      const jars: File[] = [];
      for await (const [name, entry] of handle.entries()) {
        if (entry.kind === 'file' && isModJarName(name)) {
          jars.push(await (entry as FileSystemFileHandle).getFile());
        }
      }
      return jars;
    },

    async read(path) {
      const dir = await parentDir(handle, path, false);
      if (!dir) return null;
      try {
        const file = await dir.getFileHandle(path[path.length - 1]);
        return await file.getFile();
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },

    async write(path, data) {
      const dir = await parentDir(handle, path, true);
      const file = await dir!.getFileHandle(path[path.length - 1], { create: true });
      const writable = await file.createWritable();
      try {
        await writable.write(data);
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
    },

    async remove(path) {
      const dir = await parentDir(handle, path, false);
      if (!dir) return;
      try {
        await dir.removeEntry(path[path.length - 1], { recursive: true });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'NotFoundError') return;
        throw err;
      }
    },

    async list(path) {
      const dir = await dirAt(handle, path);
      if (!dir) return [];
      const out: { name: string; kind: 'file' | 'directory' }[] = [];
      for await (const [name, entry] of dir.entries()) {
        out.push({ name, kind: entry.kind });
      }
      return out;
    },

    async ensurePermission() {
      const opts = { mode: 'readwrite' } as const;
      if ((await handle.queryPermission?.(opts)) === 'granted') return true;
      return (await handle.requestPermission?.(opts)) === 'granted';
    },
  };
}
