import { afterEach, describe, expect, it } from 'vitest';
import { ALLOWED_CDN_HOSTS, MAX_DOWNLOAD, relayDownload, sanitizeFileName } from './cf-download';
import { CF_API, createCfHandler, UPSTREAM_UA, type ProxyEnv } from './cf-proxy';

const KEY = 'test-key-$2a$10$SuperSecretValue';
const PROD = 'https://mc-mod-updater.vercel.app';
const EDGE = 'https://edge.forgecdn.net/files/1234/567/mod-1.0.jar';
const MEDIAFILEZ = 'https://mediafilez.forgecdn.net/files/1234/567/mod-1.0.jar';
const JAR = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]);

interface Call { url: string; init: RequestInit }
type Responder = (url: string, init: RequestInit) => Response | Promise<Response>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fileLookup = (file: Record<string, unknown>) => json(200, { data: [file] });
const cfFile = (downloadUrl: string | null, extra: Record<string, unknown> = {}) =>
  fileLookup({ id: 567, fileName: 'mod-1.0.jar', downloadUrl, ...extra });
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const jar = (body: BodyInit = JAR, headers: Record<string, string> = { 'content-length': String(JAR.byteLength) }) =>
  new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream', ...headers } });

/** Every response produced here, scanned for the key in afterEach. */
const seen: Response[] = [];

/**
 * `api` answers the CurseForge API lookup; `cdn` answers every other URL, in order.
 * By default: one file pointing at `edge`, and `edge` serving the jar.
 */
function setup(opts: { api?: Responder; cdn?: Responder[]; vercelEnv?: string; apiKey?: string | null; timeoutMs?: number } = {}) {
  const calls: Call[] = [];
  const logs: unknown[] = [];
  const api = opts.api ?? (() => cfFile(EDGE));
  const cdn = [...(opts.cdn ?? [() => jar()])];
  const env: ProxyEnv = {
    apiKey: opts.apiKey === null ? undefined : (opts.apiKey ?? KEY),
    vercelEnv: opts.vercelEnv ?? 'production',
    timeoutMs: opts.timeoutMs,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      if (url.startsWith(CF_API)) return api(url, init ?? {});
      const next = cdn.shift();
      if (!next) throw new Error(`unexpected fetch ${url}`);
      return next(url, init ?? {});
    }) as typeof fetch,
    log: (e) => logs.push(e),
  };
  const handler = createCfHandler(env);
  const call = async (req: Request) => {
    const res = await handler(req);
    // Streamed bodies are read by the tests themselves; only scan the headers.
    seen.push(new Response(res.headers.get('content-type') === 'application/json' ? await res.clone().text() : null, { headers: res.headers }));
    return res;
  };
  const cdnCalls = () => calls.filter((c) => !c.url.startsWith(CF_API));
  return { env, call, calls, cdnCalls, logs };
}

function download(query: string, headers: Record<string, string> = { origin: PROD }) {
  return new Request(`${PROD}/api/cf/download${query}`, { headers });
}

async function expectError(res: Response, status: number, error: string) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error });
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('content-type')).toBe('application/json');
}

/** Reads a stream chunk by chunk without keeping the bytes. */
async function drain(body: ReadableStream<Uint8Array> | null): Promise<number> {
  const reader = body!.getReader();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return total;
    total += value.byteLength;
  }
}

afterEach(async () => {
  for (const res of seen.splice(0)) {
    expect(await res.text()).not.toContain(KEY);
    for (const [name, value] of res.headers) expect(`${name}: ${value}`).not.toContain(KEY);
  }
});

describe('constants', () => {
  it('allows only the two CurseForge CDN hosts and caps downloads at 256 MiB', () => {
    expect(ALLOWED_CDN_HOSTS).toEqual(['mediafilez.forgecdn.net', 'edge.forgecdn.net']);
    expect(MAX_DOWNLOAD).toBe(256 * 1024 * 1024);
  });
});

describe('sanitizeFileName', () => {
  it('replaces anything outside [A-Za-z0-9._+-] with _', () => {
    expect(sanitizeFileName('a b/../c".jar')).toBe('a_b_.._c_.jar');
    expect(sanitizeFileName('Mod+Extra-1.2_3.jar')).toBe('Mod+Extra-1.2_3.jar');
    expect(sanitizeFileName('x\r\ny;z=é.jar')).toBe('x__y_z__.jar');
  });

  it('caps the name at 200 characters', () => {
    expect(sanitizeFileName('a'.repeat(250))).toBe('a'.repeat(200));
  });

  it('falls back to mod.jar for an empty name', () => {
    expect(sanitizeFileName('')).toBe('mod.jar');
  });
});

describe('query validation', () => {
  it.each([
    ['missing fileId', ''],
    ['empty query', '?'],
    ['empty fileId', '?fileId='],
    ['abc', '?fileId=abc'],
    ['0', '?fileId=0'],
    ['leading zero', '?fileId=01'],
    ['negative', '?fileId=-1'],
    ['exponent', '?fileId=1e3'],
    ['plus sign', '?fileId=%2B1'],
    ['plus as space', '?fileId=+1'],
    ['decimal', '?fileId=1.0'],
    ['hex', '?fileId=0x10'],
    ['whitespace', '?fileId=%201'],
    ['unsafe integer', '?fileId=9007199254740992'],
    ['duplicate fileId', '?fileId=1&fileId=2'],
    ['extra param', '?fileId=1&x=2'],
    ['extra empty param', '?fileId=1&x'],
    ['wrong case', '?fileid=1'],
  ])('%s returns 400 invalid_input', async (_, query) => {
    const { call, calls } = setup();
    await expectError(await call(download(query)), 400, 'invalid_input');
    expect(calls).toHaveLength(0);
  });

  it('accepts the largest safe integer', async () => {
    const { call, calls } = setup({ api: () => json(200, { data: [] }) });
    await call(download('?fileId=9007199254740991'));
    expect(calls[0].init.body).toBe('{"fileIds":[9007199254740991]}');
  });
});

describe('route guards', () => {
  it('a foreign Origin returns 403 forbidden and fetches nothing', async () => {
    const { call, calls } = setup();
    await expectError(await call(download('?fileId=567', { origin: 'https://evil.com' })), 403, 'forbidden');
    expect(calls).toHaveLength(0);
  });

  it('Sec-Fetch-Site: same-origin without an Origin passes', async () => {
    const { call } = setup();
    const res = await call(download('?fileId=567', { 'sec-fetch-site': 'same-origin' }));
    expect(res.status).toBe(200);
    await drain(res.body);
  });

  it('without a key returns 503 not_configured', async () => {
    const { call, calls } = setup({ apiKey: null });
    await expectError(await call(download('?fileId=567')), 503, 'not_configured');
    expect(calls).toHaveLength(0);
  });

  it('only GET is routed', async () => {
    const { call, calls } = setup();
    for (const method of ['POST', 'HEAD', 'PUT']) {
      const res = await call(new Request(`${PROD}/api/cf/download?fileId=567`, { method, headers: { origin: PROD } }));
      expect(res.status).toBe(404);
    }
    expect(calls).toHaveLength(0);
  });

  it('relayDownload itself refuses to run without a key', async () => {
    const { env, calls } = setup({ apiKey: null });
    await expectError(await relayDownload(567, env), 503, 'not_configured');
    expect(calls).toHaveLength(0);
  });
});

describe('file lookup', () => {
  it('POSTs {fileIds:[N]} to /v1/mods/files with the key', async () => {
    const { call, calls } = setup();
    const res = await call(download('?fileId=567'));
    await drain(res.body);
    expect(calls[0].url).toBe(`${CF_API}/v1/mods/files`);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe('{"fileIds":[567]}');
    expect(new Headers(calls[0].init.headers).get('x-api-key')).toBe(KEY);
  });

  it('downloadUrl: null returns 403 distribution_disallowed and never touches the CDN', async () => {
    const { call, cdnCalls } = setup({ api: () => cfFile(null) });
    await expectError(await call(download('?fileId=567')), 403, 'distribution_disallowed');
    expect(cdnCalls()).toHaveLength(0);
  });

  it.each([
    ['empty data', { data: [] }],
    ['a different file', { data: [{ id: 568, fileName: 'x.jar', downloadUrl: EDGE }] }],
  ])('%s returns 404 not_found', async (_, body) => {
    const { call, cdnCalls } = setup({ api: () => json(200, body) });
    await expectError(await call(download('?fileId=567')), 404, 'not_found');
    expect(cdnCalls()).toHaveLength(0);
  });

  it.each([
    ['an upstream 500', () => new Response('boom', { status: 500 })],
    ['an upstream 400', () => json(400, { error: 'bad' })],
    ['a non-JSON body', () => new Response('<html>', { status: 200 })],
    ['no data array', () => json(200, { data: { id: 567 } })],
    ['a non-string downloadUrl', () => cfFile(42 as unknown as string)],
    ['a missing downloadUrl', () => fileLookup({ id: 567, fileName: 'a.jar' })],
    ['a network error', () => { throw new TypeError('fetch failed'); }],
  ] as [string, Responder][])('%s returns 502 upstream_unavailable', async (_, api) => {
    const { call, cdnCalls } = setup({ api });
    await expectError(await call(download('?fileId=567')), 502, 'upstream_unavailable');
    expect(cdnCalls()).toHaveLength(0);
  });

  it('a lookup that never answers returns 504', async () => {
    const { call, cdnCalls } = setup({ timeoutMs: 50, api: () => new Promise<Response>(() => {}) });
    await expectError(await call(download('?fileId=567')), 504, 'upstream_timeout');
    expect(cdnCalls()).toHaveLength(0);
  });
});

describe('SSRF guard', () => {
  it.each([
    'http://edge.forgecdn.net/files/1/2/a.jar',
    'https://evil.com/files/1/2/a.jar',
    'https://edge.forgecdn.net.evil.com/a.jar',
    'https://evil.com/edge.forgecdn.net/a.jar',
    'https://user:pass@edge.forgecdn.net/a.jar',
    'https://user@edge.forgecdn.net/a.jar',
    'https://edge.forgecdn.net:8443/a.jar',
    'https://edge.forgecdn.net./a.jar',
    'https://forgecdn.net/a.jar',
    'https://127.0.0.1/a.jar',
    'ftp://edge.forgecdn.net/a.jar',
    '//edge.forgecdn.net/a.jar',
    '/files/a.jar',
    'not a url',
    '',
  ])('downloadUrl %j returns 502 and fetches nothing past the API', async (downloadUrl) => {
    const { call, calls } = setup({ api: () => cfFile(downloadUrl) });
    await expectError(await call(download('?fileId=567')), 502, 'upstream_unavailable');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${CF_API}/v1/mods/files`);
  });

  it('allows an explicit default port and upper-case host', async () => {
    const { call, cdnCalls } = setup({ api: () => cfFile('https://EDGE.forgecdn.net:443/files/a.jar') });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    await drain(res.body);
    expect(cdnCalls()[0].url).toBe('https://edge.forgecdn.net/files/a.jar');
  });

  it('sends no key and no client header to the CDN', async () => {
    const { call, cdnCalls } = setup({ cdn: [() => redirect(MEDIAFILEZ), () => jar()] });
    const res = await call(download('?fileId=567', {
      origin: PROD,
      cookie: 'session=abc',
      authorization: 'Bearer x',
      'x-forwarded-for': '1.2.3.4',
      range: 'bytes=0-1',
    }));
    await drain(res.body);
    expect(cdnCalls()).toHaveLength(2);
    for (const c of cdnCalls()) {
      expect(c.init.method ?? 'GET').toBe('GET');
      expect(c.init.body ?? null).toBeNull();
      expect(Object.fromEntries(new Headers(c.init.headers).entries())).toEqual({
        accept: '*/*',
        'user-agent': UPSTREAM_UA,
      });
    }
  });
});

describe('redirects', () => {
  it('edge -> 302 -> mediafilez -> 200 streams the body', async () => {
    const { call, cdnCalls } = setup({ cdn: [() => redirect(MEDIAFILEZ), () => jar()] });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JAR);
    expect(cdnCalls().map((c) => c.url)).toEqual([EDGE, MEDIAFILEZ]);
  });

  it('every CDN fetch uses redirect: manual', async () => {
    const { call, cdnCalls } = setup({ cdn: [() => redirect(MEDIAFILEZ, 301), () => redirect(EDGE, 307), () => jar()] });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    await drain(res.body);
    expect(cdnCalls()).toHaveLength(3);
    for (const c of cdnCalls()) expect(c.init.redirect).toBe('manual');
  });

  it('resolves a relative Location against the current URL', async () => {
    const { call, cdnCalls } = setup({ cdn: [() => redirect('/files/other.jar'), () => jar()] });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    await drain(res.body);
    expect(cdnCalls()[1].url).toBe('https://edge.forgecdn.net/files/other.jar');
  });

  it.each([
    'https://evil.com/a.jar',
    'http://mediafilez.forgecdn.net/a.jar',
    'https://mediafilez.forgecdn.net.evil.com/a.jar',
    'https://u:p@mediafilez.forgecdn.net/a.jar',
    'https://mediafilez.forgecdn.net:444/a.jar',
    '//evil.com/a.jar',
    'http://[::1',
  ])('a redirect to %s returns 502 and is not followed', async (location) => {
    const { call, cdnCalls } = setup({ cdn: [() => redirect(location)] });
    await expectError(await call(download('?fileId=567')), 502, 'upstream_unavailable');
    expect(cdnCalls()).toHaveLength(1);
  });

  it('a redirect without a Location returns 502', async () => {
    const { call } = setup({ cdn: [() => new Response(null, { status: 302 })] });
    await expectError(await call(download('?fileId=567')), 502, 'upstream_unavailable');
  });

  it('three chained redirects return 502 without a fourth fetch', async () => {
    const { call, cdnCalls } = setup({ cdn: [() => redirect(MEDIAFILEZ), () => redirect(EDGE), () => redirect(MEDIAFILEZ)] });
    await expectError(await call(download('?fileId=567')), 502, 'upstream_unavailable');
    expect(cdnCalls()).toHaveLength(3);
  });

  it('never passes the CDN Location back to the client', async () => {
    const { call } = setup({ cdn: [() => redirect('https://evil.com/a.jar')] });
    const res = await call(download('?fileId=567'));
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('CDN failures', () => {
  it.each([
    ['404', () => new Response('nope', { status: 404 })],
    ['500', () => new Response('boom', { status: 500 })],
    ['206', () => new Response(JAR, { status: 206 })],
    ['304', () => new Response(null, { status: 304 })],
    ['a network error', () => { throw new TypeError('fetch failed'); }],
  ] as [string, Responder][])('a CDN %s returns 502 upstream_unavailable', async (_, cdn) => {
    const { call } = setup({ cdn: [cdn] });
    await expectError(await call(download('?fileId=567')), 502, 'upstream_unavailable');
  });

  it('a Content-Length over MAX_DOWNLOAD returns 502 before streaming', async () => {
    const { call } = setup({ cdn: [() => jar(JAR, { 'content-length': String(MAX_DOWNLOAD + 1) })] });
    await expectError(await call(download('?fileId=567')), 502, 'upstream_unavailable');
  });

  it('CDN headers that never arrive return 504 after timeoutMs', async () => {
    const { call } = setup({ timeoutMs: 50, cdn: [() => new Promise<Response>(() => {})] });
    const started = Date.now();
    await expectError(await call(download('?fileId=567')), 504, 'upstream_timeout');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('the header timeout does not cut a body that keeps streaming', async () => {
    const chunks = [JAR.slice(0, 4), JAR.slice(4)];
    // Like real fetch: aborting the request's signal errors a body still in flight.
    const slowJar: Responder = (_, init) => {
      const slow = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await new Promise((r) => setTimeout(r, 60));
          if (init.signal?.aborted) return controller.error(init.signal.reason);
          const next = chunks.shift();
          if (next) controller.enqueue(next);
          else controller.close();
        },
      });
      return jar(slow);
    };
    const { call } = setup({ timeoutMs: 50, cdn: [slowJar] });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JAR);
  });
});

describe('successful relay', () => {
  it('sets exactly the download headers and passes the bytes through unchanged', async () => {
    const { call } = setup({
      api: () => cfFile(EDGE, { fileName: 'My Mod "v1"/../x.jar' }),
      cdn: [() => new Response(JAR, {
        status: 200,
        headers: {
          'content-length': String(JAR.byteLength),
          'content-type': 'text/html',
          'set-cookie': 'a=b',
          'access-control-allow-origin': '*',
          etag: '"abc"',
        },
      })],
    });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers.entries())).toEqual({
      'content-type': 'application/java-archive',
      'content-disposition': 'attachment; filename="My_Mod__v1__.._x.jar"',
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=31536000, s-maxage=86400, immutable',
      'content-length': String(JAR.byteLength),
    });
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JAR);
  });

  it('omits Content-Length and is not cached when the CDN does not send one', async () => {
    const { call } = setup({ cdn: [() => jar(new Blob([JAR]).stream(), {})] });
    const res = await call(download('?fileId=567'));
    expect(res.headers.get('content-length')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JAR);
  });

  it('ignores Content-Length when the CDN body is content-encoded (fetch decodes it)', async () => {
    const { call } = setup({ cdn: [() => jar(JAR, { 'content-length': '4', 'content-encoding': 'gzip' })] });
    const res = await call(download('?fileId=567'));
    expect(res.headers.get('content-length')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JAR);
  });

  it('falls back to mod.jar when the file has no name', async () => {
    const { call } = setup({ api: () => fileLookup({ id: 567, downloadUrl: EDGE }) });
    const res = await call(download('?fileId=567'));
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="mod.jar"');
    await drain(res.body);
  });

  it('logs only {route, status, ms}', async () => {
    const { call, logs } = setup();
    await drain((await call(download('?fileId=567'))).body);
    await call(download('?fileId=0'));
    expect(logs).toEqual([
      { route: '/api/cf/download', status: 200, ms: expect.any(Number) },
      { route: '/api/cf/download', status: 400, ms: expect.any(Number) },
    ]);
  });
});

describe('size limits on the stream', () => {
  it('a body longer than its Content-Length errors the stream', async () => {
    const { call } = setup({ cdn: [() => jar(new Blob([JAR, JAR]).stream(), { 'content-length': String(JAR.byteLength) })] });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it('a body shorter than its Content-Length errors the stream', async () => {
    const { call } = setup({ cdn: [() => jar(new Blob([JAR]).stream(), { 'content-length': String(JAR.byteLength + 1) })] });
    const res = await call(download('?fileId=567'));
    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it('a body of exactly its Content-Length streams fine', async () => {
    const { call } = setup({ cdn: [() => jar(new Blob([JAR]).stream(), { 'content-length': String(JAR.byteLength) })] });
    expect(new Uint8Array(await (await call(download('?fileId=567'))).arrayBuffer())).toEqual(JAR);
  });

  it('a body over MAX_DOWNLOAD without a Content-Length errors the stream', async () => {
    const chunk = new Uint8Array(16 * 1024 * 1024);
    let sent = 0;
    const huge = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
        if (sent > MAX_DOWNLOAD) controller.close();
      },
    });
    const { call } = setup({ cdn: [() => jar(huge, {})] });
    const res = await call(download('?fileId=567'));
    expect(res.status).toBe(200);
    await expect(drain(res.body)).rejects.toThrow();
  });
});
