import type { FolderAccess } from '../files/index.ts';
import { fetchWithRetry } from '../net/http.ts';
import type { BuildRef, Env, JarId, ScannedJar } from '../sources/types.ts';
import { openBackup, type BackupSession, type ManifestChange } from './backup.ts';

export interface UpdatePlan {
  from: Env;
  to: Env;
  updates: { jar: ScannedJar; build: BuildRef }[];
  disable: ScannedJar[];
}

export type UpdateError = 'download_failed' | 'hash_mismatch' | 'name_conflict' | 'write_failed';

export class UpdateFailure extends Error {
  error: UpdateError;
  constructor(error: UpdateError, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'UpdateFailure';
    this.error = error;
  }
}

export interface ModProgress {
  jarId: JarId;
  state: 'downloading' | 'done' | 'failed';
  error?: UpdateError;
}

export interface UpdateResult {
  session: BackupSession | null;
  changes: ManifestChange[];
  failed: { jarId: JarId; error: UpdateError }[];
}

export interface UpdaterDeps {
  folder: FolderAccess;
  fetch?: typeof fetch;
  now?: () => Date;
  onProgress?: (p: ModProgress) => void;
  concurrency?: number;
}

const DEFAULT_CONCURRENCY = 6;
const CF_DOWNLOAD = /^\/api\/cf\/download\?fileId=[1-9]\d*$/;

/** The only URLs a jar may come from. Throws UpdateFailure('download_failed') otherwise. */
export function downloadUrlFor(build: BuildRef): string {
  const url = build.downloadUrl;
  const reject = () =>
    new UpdateFailure('download_failed', `Refusing to download ${build.fileName} from ${String(url)}`);
  if (url === null) throw reject();

  if (build.source === 'modrinth') {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw reject();
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'cdn.modrinth.com') throw reject();
    return url;
  }
  if (build.source === 'curseforge' && CF_DOWNLOAD.test(url)) return url;
  throw reject();
}

const EXPECTED_ALGO = { modrinth: 'sha512', curseforge: 'sha1' } as const;
const SUBTLE_ALGO = { sha512: 'SHA-512', sha1: 'SHA-1' } as const;

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Downloads into memory and checks size and hash. Nothing touches the folder. */
export async function downloadVerified(build: BuildRef, fetchImpl?: typeof fetch): Promise<Blob> {
  const url = downloadUrlFor(build);

  let bytes: ArrayBuffer;
  try {
    const res = await fetchWithRetry(url, undefined, { fetch: fetchImpl });
    bytes = await res.arrayBuffer();
  } catch (err) {
    throw new UpdateFailure('download_failed', `Download of ${build.fileName} failed`, { cause: err });
  }

  if (bytes.byteLength !== build.size) {
    throw new UpdateFailure(
      'hash_mismatch',
      `${build.fileName}: expected ${build.size} bytes, got ${bytes.byteLength}`,
    );
  }
  // Modrinth must verify with SHA-512 and CurseForge with SHA-1; never accept a weaker substitute.
  if (build.hash.algo !== EXPECTED_ALGO[build.source]) {
    throw new UpdateFailure('hash_mismatch', `${build.fileName}: unexpected ${build.hash.algo} hash`);
  }
  const digest = toHex(await crypto.subtle.digest(SUBTLE_ALGO[build.hash.algo], bytes));
  if (digest !== build.hash.value.toLowerCase()) {
    throw new UpdateFailure('hash_mismatch', `${build.fileName}: ${build.hash.algo} mismatch`);
  }
  return new Blob([bytes]);
}

/**
 * Per update: name check → download + verify → backup old → record → write new → remove old.
 * Downloads run in parallel; everything that touches the folder runs through one promise chain,
 * so manifest rewrites never interleave. An existing jar is always either in place or backed up.
 */
export async function runUpdate(
  plan: UpdatePlan,
  deps: UpdaterDeps,
  session?: BackupSession,
): Promise<UpdateResult> {
  const { folder, onProgress } = deps;
  const backup = session ?? openBackup(folder, plan.from, plan.to, (deps.now ?? (() => new Date()))());
  const changes: ManifestChange[] = [];
  const failed: UpdateResult['failed'] = [];

  const fail = (jarId: JarId, error: UpdateError) => {
    failed.push({ jarId, error });
    onProgress?.({ jarId, state: 'failed', error });
  };

  let chain: Promise<void> = Promise.resolve();
  const serially = (job: () => Promise<void>): Promise<void> => {
    const run = chain.then(job);
    chain = run.catch(() => undefined);
    return run;
  };

  // Top-level file names, plus every name this run will write. Windows and macOS
  // filesystems are case-insensitive, so names are compared case-insensitively.
  const taken = (await folder.list([])).filter((e) => e.kind === 'file').map((e) => e.name);
  const conflicts = (next: string, old: string) =>
    taken.some((name) => name !== old && name.toLowerCase() === next.toLowerCase());

  const disables = plan.disable.map((jar) =>
    serially(async () => {
      const change: ManifestChange = { action: 'disabled', old: jar.fileName, new: null, source: null };
      try {
        await backup.backupFile(jar.fileName);
        await backup.record(change);
        changes.push(change);
        await folder.remove([jar.fileName]);
        onProgress?.({ jarId: jar.id, state: 'done' });
      } catch {
        fail(jar.id, 'write_failed');
      }
    }),
  );

  const queue: UpdatePlan['updates'] = [];
  for (const update of plan.updates) {
    const next = update.build.fileName;
    if (conflicts(next, update.jar.fileName)) fail(update.jar.id, 'name_conflict');
    else {
      taken.push(next);
      queue.push(update);
    }
  }

  const swap = ({ jar, build }: UpdatePlan['updates'][number], blob: Blob) =>
    serially(async () => {
      const old = jar.fileName;
      const next = build.fileName;
      const change: ManifestChange = { action: 'updated', old, new: next, source: build.source };
      try {
        await backup.backupFile(old);
        // Recorded before the new jar is written, so a crash mid-run is restorable.
        await backup.record(change);
        changes.push(change);
        await folder.write([next], blob);
        // Names differing only by case are the same file on case-insensitive filesystems
        // (Windows/macOS): removing the old name there would delete the new jar.
        if (next.toLowerCase() !== old.toLowerCase()) await folder.remove([old]);
        onProgress?.({ jarId: jar.id, state: 'done' });
      } catch {
        fail(jar.id, 'write_failed');
      }
    });

  const worker = async () => {
    for (let update = queue.shift(); update; update = queue.shift()) {
      onProgress?.({ jarId: update.jar.id, state: 'downloading' });
      let blob: Blob;
      try {
        blob = await downloadVerified(update.build, deps.fetch);
      } catch (err) {
        fail(update.jar.id, err instanceof UpdateFailure ? err.error : 'download_failed');
        continue;
      }
      await swap(update, blob);
    }
  };

  const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);
  await Promise.all([...disables, ...Array.from({ length: concurrency }, worker)]);
  return { session: backup, changes, failed };
}
