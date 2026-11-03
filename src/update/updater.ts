import { DISABLED_SUFFIX, isSafeJarName, nameForms, type FolderAccess } from '../files/index.ts';
import { fetchWithRetry, untilAborted } from '../net/http.ts';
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
  timeouts?: DownloadTimeouts;
  /** Retry backoff for downloads; tests pass a recorder instead of real waits. */
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_CONCURRENCY = 6;

/** The name an update writes: the upstream name, kept disabled when the old jar was. */
export function writtenName({ jar, build }: UpdatePlan['updates'][number]): string {
  return jar.disabled ? build.fileName + DISABLED_SUFFIX : build.fileName;
}

/**
 * Whether `next` would clash with a name in `taken` other than `old`. `x.jar` and `x.jar.disabled`
 * hold the same name (enabling one would collide with the other), and Windows and macOS
 * filesystems are case-insensitive, so both spellings are compared case-insensitively.
 */
export function nameConflicts(taken: string[], next: string, old: string): boolean {
  const forms = nameForms(next).map((n) => n.toLowerCase());
  return taken.some((name) => name !== old && forms.includes(name.toLowerCase()));
}

/** Runs `job` over `items` with at most `concurrency` in flight. */
export async function runPool<T>(items: T[], concurrency: number, job: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await job(item);
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
}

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

/**
 * Downloads time out when they stall, never for being slow: six jars share the connection and a
 * big one can take minutes, so there is no cap on the total time while bytes keep arriving.
 */
export const DOWNLOAD_HEADERS_TIMEOUT_MS = 30_000; // per attempt, from request start to response headers
export const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000; // longest gap between body chunks

export interface DownloadTimeouts {
  headersTimeoutMs?: number;
  idleTimeoutMs?: number;
}

/** Reads the whole body, calling `onData` before the first read and after every chunk. */
async function readBody(res: Response, signal: AbortSignal, onData: () => void): Promise<Uint8Array<ArrayBuffer>> {
  onData();
  if (!res.body) return new Uint8Array(await untilAborted(res.arrayBuffer(), signal));
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await untilAborted(reader.read(), signal);
      if (done) break;
      chunks.push(value);
      length += value.byteLength;
      onData();
    }
  } catch (err) {
    reader.cancel(err).catch(() => undefined); // a stream the abort did not reach
    throw err;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Downloads into memory and checks size and hash. Nothing touches the folder. */
export async function downloadVerified(
  build: BuildRef,
  fetchImpl?: typeof fetch,
  timeouts: DownloadTimeouts = {},
  sleep?: (ms: number) => Promise<void>,
): Promise<Blob> {
  const url = downloadUrlFor(build);
  const { headersTimeoutMs = DOWNLOAD_HEADERS_TIMEOUT_MS, idleTimeoutMs = DOWNLOAD_IDLE_TIMEOUT_MS } = timeouts;

  // One controller for the whole download; a stall timer aborts it, which cancels the fetch.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stallAfter = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new DOMException(`${build.fileName}: no data for ${ms} ms`, 'TimeoutError')),
      ms,
    );
  };
  // The headers timer runs per attempt, so a 429 Retry-After wait never counts against it.
  const timedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    stallAfter(headersTimeoutMs);
    try {
      return await (fetchImpl ?? globalThis.fetch)(input, init);
    } finally {
      clearTimeout(timer);
    }
  }) as typeof fetch;

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const res = await fetchWithRetry(
      url,
      { signal: controller.signal },
      { fetch: timedFetch, timeoutMs: null, sleep },
    );
    bytes = await readBody(res, controller.signal, () => stallAfter(idleTimeoutMs));
  } catch (err) {
    controller.abort();
    throw new UpdateFailure('download_failed', `Download of ${build.fileName} failed`, { cause: err });
  } finally {
    clearTimeout(timer);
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

  let chain: Promise<unknown> = Promise.resolve();
  const serially = <T>(job: () => Promise<T>): Promise<T> => {
    const run = chain.then(job);
    chain = run.catch(() => undefined);
    return run;
  };

  // Every top-level entry (files and folders) except the jars this run disables, plus every name
  // this run will write.
  const disabling = new Set(plan.disable.map((jar) => jar.fileName));
  const taken = (await folder.list([])).map((e) => e.name).filter((name) => !disabling.has(name));

  // Disables are queued first, so each one has finished before any swap that reuses its name.
  // Resolves to whether the jar's name is free now (backed up and removed).
  const freed = new Map<string, Promise<boolean>>();
  for (const jar of plan.disable) {
    const done = serially(async () => {
      const change: ManifestChange = { action: 'disabled', old: jar.fileName, new: null, source: null };
      try {
        await backup.backupFile(jar.fileName);
        await backup.record(change);
        changes.push(change);
        await folder.remove([jar.fileName]);
        onProgress?.({ jarId: jar.id, state: 'done' });
        return true;
      } catch {
        fail(jar.id, 'write_failed');
        return false;
      }
    });
    freed.set(jar.fileName.toLowerCase(), done.then((ok) => ok, () => false));
  }

  const queue: UpdatePlan['updates'] = [];
  for (const update of plan.updates) {
    const next = writtenName(update);
    // Upstream names are untrusted: only a plain top-level jar name may be written.
    if (!isSafeJarName(update.build.fileName) || nameConflicts(taken, next, update.jar.fileName)) {
      fail(update.jar.id, 'name_conflict');
    }
    else {
      taken.push(next);
      queue.push(update);
    }
  }

  const swap = (update: UpdatePlan['updates'][number], blob: Blob) =>
    serially(async () => {
      const { jar, build } = update;
      const old = jar.fileName;
      const next = writtenName(update);
      const change: ManifestChange = { action: 'updated', old, new: next, source: build.source };
      const renamed = next.toLowerCase() !== old.toLowerCase();
      // A jar this run disables that still holds either form of the name must not be overwritten
      // or shadowed (it may have no backup).
      const held = await Promise.all(nameForms(next).map((n) => freed.get(n.toLowerCase())));
      if (held.includes(false)) {
        fail(jar.id, 'name_conflict');
        return;
      }
      let writing = false;
      try {
        await backup.backupFile(old);
        // Recorded before the new jar is written, so a crash mid-run is restorable.
        await backup.record(change);
        changes.push(change);
        writing = true;
        await folder.write([next], blob);
        if (renamed) await folder.remove([old]);
        else if (next !== old) {
          // Case-only rename. On case-insensitive filesystems (Windows/macOS) old and next are
          // the same file, and removing old would delete the new jar. Remove old only when the
          // listing shows both as separate entries (a case-sensitive filesystem).
          const names = (await folder.list([])).map((e) => e.name);
          if (names.includes(old) && names.includes(next)) await folder.remove([old]);
        }
        onProgress?.({ jarId: jar.id, state: 'done' });
      } catch {
        // Writing `next` or removing `old` failed: a partial or duplicate `next` beside `old` would
        // make the game load the mod twice (or a broken jar) and make Retry hit name_conflict forever.
        // The conflict check proved `next` was free (or freed by a disable), so removing it is safe;
        // keep it if `old` is gone.
        if (writing && renamed) {
          try {
            if (await folder.read([old])) await folder.remove([next]);
          } catch {
            // best effort: the change is recorded, so Restore still fixes the folder
          }
        }
        fail(jar.id, 'write_failed');
      }
    });

  const downloads = runPool(queue, deps.concurrency ?? DEFAULT_CONCURRENCY, async (update) => {
    onProgress?.({ jarId: update.jar.id, state: 'downloading' });
    let blob: Blob;
    try {
      blob = await downloadVerified(update.build, deps.fetch, deps.timeouts, deps.sleep);
    } catch (err) {
      fail(update.jar.id, err instanceof UpdateFailure ? err.error : 'download_failed');
      return;
    }
    await swap(update, blob);
  });
  await Promise.all([...freed.values(), downloads]);
  return { session: backup, changes, failed };
}
