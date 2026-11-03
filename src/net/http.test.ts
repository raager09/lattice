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

  it.each([400, 401, 403, 404, 410, 501])('%i is not retried', async (status) => {
    const { fn, calls } = stub([new Response('', { status })]);
    const { sleeps, sleep } = recorder();
    const err = await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(status);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it.each([500, 502, 503, 504])('retries %i with the same backoff', async (status) => {
    const { fn, calls } = stub([new Response('', { status }), new Response('', { status }), new Response('ok')]);
    const { sleeps, sleep } = recorder();
    const res = await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep });
    expect(await res.text()).toBe('ok');
    expect(sleeps).toEqual([2000, 4000]);
    expect(calls).toHaveLength(3);
  });

  it('gives up on a 5xx after the same number of retries', async () => {
    const { fn, calls } = stub(Array.from({ length: 4 }, () => new Response('', { status: 503 })));
    const { sleeps, sleep } = recorder();
    const err = await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(503);
    expect(sleeps).toEqual([2000, 4000, 8000]);
    expect(calls).toHaveLength(4);
  });

  it('honors Retry-After on a 503', async () => {
    const { fn } = stub([new Response('', { status: 503, headers: { 'Retry-After': '3' } }), new Response('ok')]);
    const { sleeps, sleep } = recorder();
    await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep });
    expect(sleeps).toEqual([3000]);
  });
});

describe('fetchWithRetry network errors', () => {
  const flaky = (failures: number, error: () => unknown = () => new TypeError('Failed to fetch')) => {
    let calls = 0;
    const fn = (async () => {
      calls++;
      if (calls <= failures) throw error();
      return new Response('ok');
    }) as unknown as typeof fetch;
    return { fn, calls: () => calls };
  };

  it('retries a rejected fetch (TypeError) with the same backoff', async () => {
    const { fn, calls } = flaky(2);
    const { sleeps, sleep } = recorder();
    const res = await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep });
    expect(await res.text()).toBe('ok');
    expect(sleeps).toEqual([2000, 4000]);
    expect(calls()).toBe(3);
  });

  it('rethrows the network error once retries run out', async () => {
    const { fn, calls } = flaky(Infinity);
    const { sleeps, sleep } = recorder();
    const err = await fetchWithRetry('http://x/', undefined, { fetch: fn, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(sleeps).toEqual([2000, 4000, 8000]);
    expect(calls()).toBe(4);
  });

  it('does not retry other rejections', async () => {
    const { fn, calls } = flaky(1, () => new Error('boom'));
    const { sleeps, sleep } = recorder();
    await expect(fetchWithRetry('http://x/', undefined, { fetch: fn, sleep })).rejects.toThrow('boom');
    expect(calls()).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it("does not retry after the caller's abort", async () => {
    const caller = new AbortController();
    let calls = 0;
    const fn = (async () => {
      calls++;
      caller.abort();
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const { sleeps, sleep } = recorder();
    for (const timeoutMs of [undefined, null]) {
      calls = 0;
      await expect(fetchWithRetry('http://x/', { signal: caller.signal }, { fetch: fn, sleep, timeoutMs })).rejects.toThrow();
      expect(calls).toBe(1);
    }
    expect(sleeps).toEqual([]);
  });

  it("does not retry an AbortError from the caller's signal", async () => {
    const caller = new AbortController();
    caller.abort();
    const { fn, calls } = flaky(1, () => new DOMException('aborted', 'AbortError'));
    const { sleeps, sleep } = recorder();
    const err = await fetchWithRetry('http://x/', { signal: caller.signal }, { fetch: fn, sleep, timeoutMs: null }).catch((e) => e);
    expect((err as DOMException).name).toBe('AbortError');
    expect(calls()).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('stops waiting out a backoff when the caller aborts', async () => {
    const caller = new AbortController();
    const { fn, calls } = flaky(Infinity);
    const sleep = () => {
      caller.abort();
      return new Promise<void>(() => {});
    };
    const err = await fetchWithRetry('http://x/', { signal: caller.signal }, { fetch: fn, sleep }).catch((e) => e);
    expect((err as DOMException).name).toBe('AbortError');
    expect(calls()).toBe(1);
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

  it('does not retry a timed-out attempt', async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const { sleeps, sleep } = recorder();
    const err = await fetchWithRetry('http://x/', undefined, { fetch: stalled(seen), timeoutMs: 20, sleep }).catch((e) => e);
    expect((err as DOMException).name).toBe('TimeoutError');
    expect(seen).toHaveLength(1);
    expect(sleeps).toEqual([]);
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
