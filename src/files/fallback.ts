import { Zip, ZipPassThrough } from 'fflate';
import type { JarId } from '../sources/types.ts';
import { backupFolderName, type ManifestChange } from '../update/backup.ts';
import {
  DEFAULT_CONCURRENCY,
  downloadVerified,
  runPool,
  UpdateFailure,
  type DownloadTimeouts,
  type ModProgress,
  type UpdateError,
  type UpdatePlan,
  type UpdateResult,
} from '../update/updater.ts';
import { isModJarName, isSafeJarName, ReadOnlyFolderError, type FolderAccess } from './index.ts';

function relativePath(file: File): string {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
}

/** Dropped files have no relative path; picked folders are `<folder>/<file>`. */
function isTopLevel(file: File): boolean {
  const path = relativePath(file);
  return path === '' || path.split('/').length === 2;
}

/** Read-only folder built from an `<input webkitdirectory>` or dropped files. */
export function createFallbackFolder(files: File[], name: string): FolderAccess {
  const readOnly = async (): Promise<never> => {
    throw new ReadOnlyFolderError();
  };
  return {
    name,
    writable: false,
    listJars: async () => files.filter((f) => isTopLevel(f) && isModJarName(f.name)),
    read: readOnly,
    write: readOnly,
    remove: readOnly,
    list: readOnly,
    ensurePermission: async () => true,
  };
}

const SOURCE_LABEL = { modrinth: 'Modrinth', curseforge: 'CurseForge' } as const;
const FAILURE_LABEL: Record<UpdateError, string> = {
  hash_mismatch: 'hash mismatch',
  download_failed: 'download failed',
  name_conflict: 'name conflict',
  write_failed: 'write failed',
};

export interface FallbackDeps {
  fetch?: typeof fetch;
  onProgress?: (p: ModProgress) => void;
  now?: () => Date;
  timeouts?: DownloadTimeouts;
}

/**
 * Downloads and verifies every update in memory, then zips the complete updated folder
 * (unchanged jars, new jars, CHANGES.txt) for browsers that cannot write to folders.
 */
export async function buildUpdatedZip(
  plan: UpdatePlan,
  files: File[],
  deps: FallbackDeps = {},
): Promise<{ zip: Blob; fileName: string; result: UpdateResult }> {
  const { onProgress } = deps;
  const failed: UpdateResult['failed'] = [];
  const fail = (jarId: JarId, error: UpdateError) => {
    failed.push({ jarId, error });
    onProgress?.({ jarId, state: 'failed', error });
  };

  const disabled = new Set(plan.disable.map((j) => j.fileName));
  const taken = files.filter((f) => !disabled.has(f.name)).map((f) => f.name);
  const conflicts = (next: string, old: string) =>
    taken.some((name) => name !== old && name.toLowerCase() === next.toLowerCase());

  const queue: UpdatePlan['updates'] = [];
  for (const update of plan.updates) {
    const next = update.build.fileName;
    if (!isSafeJarName(next) || conflicts(next, update.jar.fileName)) {
      fail(update.jar.id, 'name_conflict');
    } else {
      taken.push(next);
      queue.push(update);
    }
  }

  const downloaded = new Map<UpdatePlan['updates'][number], Uint8Array>();
  await runPool(queue, DEFAULT_CONCURRENCY, async (update) => {
    onProgress?.({ jarId: update.jar.id, state: 'downloading' });
    try {
      const blob = await downloadVerified(update.build, deps.fetch, deps.timeouts);
      downloaded.set(update, new Uint8Array(await blob.arrayBuffer()));
      onProgress?.({ jarId: update.jar.id, state: 'done' });
    } catch (err) {
      fail(update.jar.id, err instanceof UpdateFailure ? err.error : 'download_failed');
    }
  });

  const succeeded = plan.updates.filter((u) => downloaded.has(u));
  const replaced = new Set(succeeded.map((u) => u.jar.fileName));
  const changes: ManifestChange[] = [
    ...succeeded.map((u): ManifestChange => ({
      action: 'updated', old: u.jar.fileName, new: u.build.fileName, source: u.build.source,
    })),
    ...plan.disable.map((jar): ManifestChange => ({ action: 'disabled', old: jar.fileName, new: null, source: null })),
  ];
  for (const jar of plan.disable) onProgress?.({ jarId: jar.id, state: 'done' });

  const oldNameById = new Map(plan.updates.map((u) => [u.jar.id, u.jar.fileName]));
  const lines = [
    ...changes.map((c) =>
      c.action === 'updated'
        ? `Updated ${c.old} → ${c.new} (${SOURCE_LABEL[c.source!]})`
        : `Disabled ${c.old}`,
    ),
    ...plan.updates.flatMap((u) => {
      const f = failed.find((x) => x.jarId === u.jar.id);
      return f ? [`Failed ${oldNameById.get(f.jarId)}: ${FAILURE_LABEL[f.error]} (kept old version)`] : [];
    }),
  ];

  const chunks: Uint8Array[] = [];
  let zipError: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) zipError = err;
    else chunks.push(chunk);
  });
  const addEntry = (entry: ZipPassThrough, data: Uint8Array) => {
    zip.add(entry);
    entry.push(data, true);
  };
  for (const f of files) {
    if (disabled.has(f.name) || replaced.has(f.name)) continue;
    addEntry(new ZipPassThrough(f.name), new Uint8Array(await f.arrayBuffer()));
  }
  for (const u of succeeded) addEntry(new ZipPassThrough(u.build.fileName), downloaded.get(u)!);
  addEntry(new ZipPassThrough('CHANGES.txt'), new TextEncoder().encode(lines.map((l) => `${l}\n`).join('')));
  zip.end();
  if (zipError) throw zipError;

  return {
    zip: new Blob(chunks as BlobPart[], { type: 'application/zip' }),
    fileName: `mods-updated-${backupFolderName((deps.now ?? (() => new Date()))())}.zip`,
    result: { session: null, changes, failed },
  };
}
