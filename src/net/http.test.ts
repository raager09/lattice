import { describe, expect, it } from 'vitest';
import { fetchJson, fetchWithRetry, HttpError } from './http';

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

describe('fetchJson', () => {
  it('parses body', async () => {
    const { fn } = stub([new Response('{"a":1}')]);
    expect(await fetchJson('http://x/', undefined, { fetch: fn })).toEqual({ a: 1 });
  });
});
