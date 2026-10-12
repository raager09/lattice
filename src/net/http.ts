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
}

const MAX_DELAY_MS = 30_000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryDelay(res: Response, attempt: number): number {
  const header = res.headers.get('Retry-After')?.trim();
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

export async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  opts: RetryOpts = {},
): Promise<Response> {
  const retries = opts.retries ?? 3;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    const doFetch = opts.fetch ?? globalThis.fetch;
    const res = await doFetch(url, init);
    if (res.ok) return res;
    if (res.status === 429 && attempt < retries) {
      await sleep(retryDelay(res, attempt));
      continue;
    }
    throw new HttpError(res.status, url);
  }
}

export async function fetchJson<T>(
  url: string,
  init?: RequestInit,
  opts?: RetryOpts,
): Promise<T> {
  const res = await fetchWithRetry(url, init, opts);
  return (await res.json()) as T;
}
