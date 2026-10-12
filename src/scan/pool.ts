import type { JarId, ScannedJar } from '../sources/types';

export interface ScanCallbacks {
  onStart(id: JarId): void;
  onDone(jar: ScannedJar): void;
}

type WorkerReply = { seq: number; ok: true; jar: ScannedJar } | { seq: number; ok: false; message: string };

export function poolSize(hc?: number): number {
  if (hc === undefined || !Number.isFinite(hc)) return 2;
  return Math.min(8, Math.max(2, Math.floor(hc)));
}

function failed(file: File): ScannedJar {
  return { id: file.name, fileName: file.name, size: file.size, sha1: '', cfFingerprint: 0, meta: null };
}

export function scanFiles(files: File[], cb: ScanCallbacks, signal: AbortSignal, size: number = poolSize(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined)): Promise<ScannedJar[]> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Scan aborted', 'AbortError'));
      return;
    }
    const results: ScannedJar[] = new Array(files.length);
    const workers: Worker[] = [];
    let next = 0;
    let remaining = files.length;
    let finished = false;

    const finish = (err?: unknown) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', onAbort);
      workers.forEach((w) => w.terminate());
      if (err !== undefined) reject(err);
      else resolve(results);
    };
    const onAbort = () => finish(new DOMException('Scan aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort);

    if (files.length === 0) {
      finish();
      return;
    }

    const count = Math.min(size, files.length);
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      workers.push(worker);
      let inflight = -1;

      const complete = (idx: number, jar: ScannedJar) => {
        if (finished) return;
        results[idx] = jar;
        inflight = -1;
        cb.onDone(jar);
        if (--remaining === 0) finish();
        else dispatch();
      };
      const dispatch = () => {
        if (finished || next >= files.length) return;
        inflight = next++;
        const file = files[inflight];
        cb.onStart(file.name);
        worker.postMessage({ seq: inflight, file });
      };

      worker.onmessage = (e: MessageEvent<WorkerReply>) => {
        const r = e.data;
        complete(r.seq, r.ok ? r.jar : failed(files[r.seq]));
      };
      worker.onerror = (e) => {
        e.preventDefault?.();
        if (inflight >= 0) complete(inflight, failed(files[inflight]));
      };
      dispatch();
    }
  });
}
