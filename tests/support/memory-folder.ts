import { isModJarName, type FolderAccess, type RelPath } from '../../src/files/index.ts';

type Op = 'read' | 'write' | 'remove';

export interface MemoryFolderOptions {
  failOn?: (op: Op, path: RelPath) => boolean;
}

/** In-memory FolderAccess for tests. Keys are `/`-joined paths. */
export function createMemoryFolder(
  files: Record<string, string | Uint8Array>,
  opts: MemoryFolderOptions = {},
): FolderAccess & { snapshot(): Record<string, Uint8Array> } {
  const encoder = new TextEncoder();
  const store = new Map<string, Uint8Array>();
  for (const [key, value] of Object.entries(files)) {
    store.set(key, typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value));
  }

  const check = (op: Op, path: RelPath) => {
    if (opts.failOn?.(op, path)) throw new Error('injected');
  };
  const toFile = (key: string, bytes: Uint8Array) =>
    new File([bytes as BlobPart], key.split('/').pop()!);

  return {
    name: 'mods',
    writable: true,

    async listJars() {
      return [...store]
        .filter(([key]) => !key.includes('/') && isModJarName(key))
        .map(([key, bytes]) => toFile(key, bytes));
    },

    async read(path) {
      check('read', path);
      const key = path.join('/');
      const bytes = store.get(key);
      return bytes ? toFile(key, bytes) : null;
    },

    async write(path, data) {
      check('write', path);
      store.set(path.join('/'), new Uint8Array(await data.arrayBuffer()));
    },

    async remove(path) {
      check('remove', path);
      const key = path.join('/');
      store.delete(key);
      for (const k of [...store.keys()]) if (k.startsWith(key + '/')) store.delete(k);
    },

    async list(path) {
      const prefix = path.length ? path.join('/') + '/' : '';
      const entries = new Map<string, 'file' | 'directory'>();
      for (const key of store.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length).split('/');
        entries.set(rest[0], rest.length > 1 ? 'directory' : 'file');
      }
      return [...entries].map(([name, kind]) => ({ name, kind }));
    },

    async ensurePermission() {
      return true;
    },

    snapshot() {
      return Object.fromEntries([...store].map(([k, v]) => [k, new Uint8Array(v)]));
    },
  };
}
