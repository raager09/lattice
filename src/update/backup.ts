import { APP_NAME } from '../brand.ts';
import { isSafeModFileName, type FolderAccess, type RelPath } from '../files/index.ts';
import type { Env, SourceId } from '../sources/types.ts';

// Derived from the brand: renaming the app after launch would orphan users' existing backups.
export const BACKUP_DIR = `.${APP_NAME}-backup`;
const MANIFEST = 'manifest.json';

export interface ManifestChange {
  action: 'updated' | 'disabled';
  old: string;
  new: string | null;
  source: SourceId | null;
}

export interface Manifest {
  app: typeof APP_NAME;
  created: string;
  from: Env;
  to: Env;
  changes: ManifestChange[];
}

/** UTC, `:` replaced with `-`, no milliseconds: '2026-10-11T21-04-33'. */
export function backupFolderName(d: Date): string {
  return d.toISOString().slice(0, 19).replace(/:/g, '-');
}

export interface BackupSession {
  readonly dir: RelPath;
  /**
   * Copies <fileName> into the backup folder. Throws if it does not exist. Never overwrites a copy:
   * a name this session already backed up or one already in the folder is kept, so a Retry after a
   * half-applied swap can't replace the original with the new bytes.
   */
  backupFile(fileName: string): Promise<void>;
  /** Appends a change and rewrites the manifest. */
  record(change: ManifestChange): Promise<void>;
}

/** Lazy: nothing is written until the first backupFile/record call. */
export function openBackup(folder: FolderAccess, from: Env, to: Env, now: Date): BackupSession {
  const dir: RelPath = [BACKUP_DIR, backupFolderName(now)];
  const manifest: Manifest = { app: APP_NAME, created: now.toISOString(), from, to, changes: [] };
  let chain: Promise<void> = Promise.resolve();
  // Exact names: on a case-sensitive filesystem `A.jar` and `a.jar` are two jars that both need a
  // copy. On Windows and macOS the folder check below resolves them to the same file instead.
  const backedUp = new Set<string>();

  return {
    dir,

    async backupFile(fileName) {
      if (backedUp.has(fileName)) return;
      if (await folder.read([...dir, fileName])) {
        backedUp.add(fileName);
        return;
      }
      const file = await folder.read([fileName]);
      if (!file) throw new Error(`Cannot back up ${fileName}: file not found`);
      await folder.write([...dir, fileName], file);
      backedUp.add(fileName);
    },

    record(change) {
      manifest.changes.push(change);
      const write = chain.then(() =>
        folder.write(
          [...dir, MANIFEST],
          new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
        ),
      );
      // A failed write must not poison later records.
      chain = write.catch(() => undefined);
      return write;
    },
  };
}

async function readManifest(folder: FolderAccess, dir: RelPath): Promise<Manifest | null> {
  try {
    const file = await folder.read([...dir, MANIFEST]);
    if (!file) return null;
    const parsed: unknown = JSON.parse(await file.text());
    if (
      parsed &&
      typeof parsed === 'object' &&
      (parsed as Manifest).app === APP_NAME &&
      Array.isArray((parsed as Manifest).changes)
    ) {
      return parsed as Manifest;
    }
  } catch {
    // unparseable manifest: not a usable backup
  }
  return null;
}

export async function findLatestBackup(
  folder: FolderAccess,
): Promise<{ dir: RelPath; manifest: Manifest } | null> {
  const names = (await folder.list([BACKUP_DIR]))
    .filter((e) => e.kind === 'directory')
    .map((e) => e.name)
    .sort()
    .reverse();
  for (const name of names) {
    const dir: RelPath = [BACKUP_DIR, name];
    const manifest = await readManifest(folder, dir);
    if (manifest) return { dir, manifest };
  }
  return null;
}

/**
 * Reverses the newest backup. Idempotent: backup copies are kept until every
 * change has been restored, so a failed restore can simply be retried.
 */
export async function restoreLatest(folder: FolderAccess): Promise<{ restored: number } | null> {
  const found = await findLatestBackup(folder);
  if (!found) return null;
  const { dir, manifest } = found;

  let restored = 0;
  for (const change of [...manifest.changes].reverse()) {
    const copy = await folder.read([...dir, change.old]);
    if (!copy) continue;
    // Buffer first: File reads are lazy, and nothing may be deleted until the
    // backup bytes are safely in memory.
    const bytes = new Blob([await copy.arrayBuffer()]);
    // Never remove a `new` that isn't a plain top-level jar name (enabled or disabled): a manifest naming
    // `.lattice-backup` (or a subfolder) would otherwise delete a whole directory tree.
    if (
      change.action === 'updated' &&
      change.new !== null &&
      change.new !== change.old &&
      isSafeModFileName(change.new)
    ) {
      await folder.remove([change.new]);
    }
    await folder.write([change.old], bytes);
    restored++;
  }
  await folder.remove(dir);
  return { restored };
}
