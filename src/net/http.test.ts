import { describe, expect, it } from 'vitest';
import { DEFAULT_TIMEOUT_MS, fetchJson, fetchWithRetry, HttpError } from './http';

function stub(responses: Response[]) {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    const r = responses.shift();
    if (!r) throw new Error('no more responses');
    return r;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function recorder() {
  const sleeps: number[] = [];
  return { sleeps, sleep: async (ms: number) => void sleeps.push(ms) };
}

const r429 = (headers?: Record<string, string>) => new Response('', { status: 429, headers });

describe('fetchWithRetry', () => {
  it('retries 429 with 2s/4s/8s then throws', async () => {
    const { fn, calls } = stub([r429(), r429(), r429(), r429()]);
    const { sleeps, sleep } = recorder();
    const err = await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(429);
    expect(sleeps).toEqual([2000, 4000, 8000]);
    expect(calls).toHaveLength(4);
  });

  it('honors Retry-After seconds', async () => {
    const { fn } = stub([r429({ 'Retry-After': '5' }), new Response('ok')]);
    const { sleeps, sleep } = recorder();
    await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep });
    expect(sleeps).toEqual([5000]);
  });

  it('caps Retry-After at 30s', async () => {
    const { fn } = stub([r429({ 'Retry-After': '600' }), new Response('ok')]);
    const { sleeps, sleep } = recorder();
    await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep });
    expect(sleeps).toEqual([30000]);
  });

  it('non-429 errors are not retried', async () => {
    const { fn, calls } = stub([new Response('', { status: 500 })]);
    const { sleeps, sleep } = recorder();
    const err = await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(500);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });
});

describe('fetchWithRetry timeouts', () => {
  const stalled = (seen: (AbortSignal | null | undefined)[] = []) =>
    ((_url: string, init?: RequestInit) => {
      seen.push(init?.signal);
      return new Promise<Response>(() => {}); // never settles, even when aborted
    }) as unknown as typeof fetch;

  it('rejects a stalled attempt after timeoutMs', async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const err = await fetchWithRetry('http://x/', undefined, { fetch: stalled(seen), timeoutMs: 20 }).catch((e) => e);
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('TimeoutError');
    expect(seen[0]?.aborted).toBe(true);
  });

  it('fetchJson rejects too, so a stalled lookup fails instead of hanging', async () => {
    await expect(fetchJson('http://x/', undefined, { fetch: stalled(), timeoutMs: 20 })).rejects.toThrow();
  });

  it('gives every attempt a signal, 20 s by default', async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const fn = ((_url: string, init?: RequestInit) => {
      seen.push(init?.signal);
      return Promise.resolve(new Response('ok'));
    }) as unknown as typeof fetch;
    await fetchWithRetry('http://x/', undefined, { fetch: fn });
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.aborted).toBe(false);
    expect(DEFAULT_TIMEOUT_MS).toBe(20_000);
  });

  it("still honors the caller's signal", async () => {
    const caller = new AbortController();
    const pending = fetchWithRetry('http://x/', { signal: caller.signal }, { fetch: stalled(), timeoutMs: 60_000 });
    caller.abort();
    const err = await pending.catch((e) => e);
    expect((err as DOMException).name).toBe('AbortError');
  });

  it("timeoutMs: null leaves the attempt to the caller's signal alone", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const caller = new AbortController();
    const pending = fetchWithRetry('http://x/', { signal: caller.signal }, { fetch: stalled(seen), timeoutMs: null });
    expect(seen[0]).toBe(caller.signal);
    caller.abort();
    const err = await pending.catch((e) => e);
    expect((err as DOMException).name).toBe('AbortError');
  });
});

describe('fetchJson', () => {
  it('parses body', async () => {
    const { fn } = stub([new Response('{"a":1}')]);
    expect(await fetchJson('http://x/', undefined, { fetch: fn })).toEqual({ a: 1 });
  });
});
