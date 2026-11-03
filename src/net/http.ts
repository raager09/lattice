export class HttpError extends Error {
  status: number;
  url: string;
  constructor(status: number, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
  }
}

export interface RetryOpts {
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
  /**
   * Per attempt, including reading the body; rejects with a `TimeoutError` DOMException.
   * `null` turns it off, leaving the attempt to the caller's signal (downloads time out stalls themselves).
   */
  timeoutMs?: number | null;
}

/** Long enough for a slow API answer; a stalled lookup then fails instead of spinning forever. */
export const DEFAULT_TIMEOUT_MS = 20_000;

const MAX_DELAY_MS = 30_000;

/** Rate limits and transient server failures; any other status is final. */
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryDelay(res: Response | null, attempt: number): number {
  const header = res?.headers.get('Retry-After')?.trim();
  if (header) {
    let ms = NaN;
    if (/^\d+$/.test(header)) ms = Number(header) * 1000;
    else {
      const date = Date.parse(header);
      if (!Number.isNaN(date)) ms = Math.max(0, date - Date.now());
    }
    if (!Number.isNaN(ms)) return Math.min(ms, MAX_DELAY_MS);
  }
  return 2000 * 2 ** attempt;
}

/** The attempt's timeout, combined with the caller's signal where the browser can (AbortSignal.any). */
function attemptSignal(timeoutMs: number | null, caller: AbortSignal | null | undefined): AbortSignal | undefined {
  if (timeoutMs === null) return caller ?? undefined;
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!caller) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([caller, timeout]) : caller;
}

/** Settles with `promise`, or rejects with the signal's reason once it aborts, whichever comes first. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  opts: RetryOpts = {},
): Promise<Response> {
  const retries = opts.retries ?? 3;
  const sleep = opts.sleep ?? defaultSleep;
  const caller = init?.signal;
  for (let attempt = 0; ; attempt++) {
    const doFetch = opts.fetch ?? globalThis.fetch;
    const signal = attemptSignal(opts.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : opts.timeoutMs, caller);
    const pending = doFetch(url, { ...init, signal });
    let res: Response;
    try {
      res = await (signal ? untilAborted(pending, signal) : pending);
    } catch (err) {
      // fetch rejects with a TypeError when the network fails before headers arrive. An abort,
      // the caller's or a timeout's, is final: a stalled attempt must not quietly start over.
      if (!(err instanceof TypeError) || caller?.aborted || attempt >= retries) throw err;
      await backoff(sleep(retryDelay(null, attempt)), caller);
      continue;
    }
    if (res.ok) return res;
    if (RETRY_STATUSES.has(res.status) && attempt < retries) {
      await backoff(sleep(retryDelay(res, attempt)), caller);
      continue;
    }
    throw new HttpError(res.status, url);
  }
}

/** Waits out a retry delay, but gives up as soon as the caller aborts. */
async function backoff(wait: Promise<void>, caller: AbortSignal | null | undefined): Promise<void> {
  await (caller ? untilAborted(wait, caller) : wait);
}

export async function fetchJson<T>(
  url: string,
  init?: RequestInit,
  opts?: RetryOpts,
): Promise<T> {
  const res = await fetchWithRetry(url, init, opts);
  return (await res.json()) as T;
}
