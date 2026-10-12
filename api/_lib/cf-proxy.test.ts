import { afterEach, describe, expect, it } from 'vitest';
import { CF_API, createCfHandler, isAllowedOrigin, UPSTREAM_UA, type ProxyEnv } from './cf-proxy';

const KEY = 'test-key-$2a$10$SuperSecretValue';
const PROD = 'https://mc-mod-updater.vercel.app';
const PREVIEW = 'https://mc-mod-updater-git-feat-x-raager.vercel.app';

interface Call { url: string; init: RequestInit }
type Responder = (url: string, init: RequestInit) => Response | Promise<Response>;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** Every response produced in this file, scanned for the key in afterEach. */
const seen: Response[] = [];

function setup(opts: { apiKey?: string | null; vercelEnv?: string; respond?: Responder; timeoutMs?: number } = {}) {
  const calls: Call[] = [];
  const logs: unknown[] = [];
  const respond: Responder = opts.respond ?? (() => json(200, { data: [] }));
  const env: ProxyEnv = {
    apiKey: opts.apiKey === null ? undefined : (opts.apiKey ?? KEY),
    vercelEnv: opts.vercelEnv ?? 'production',
    timeoutMs: opts.timeoutMs,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      return respond(url, init ?? {});
    }) as typeof fetch,
    log: (e) => logs.push(e),
  };
  const handler = createCfHandler(env);
  const call = async (req: Request) => {
    const res = await handler(req);
    seen.push(res.clone());
    return res;
  };
  return { call, calls, logs };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${PROD}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: PROD, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function get(path: string, headers: Record<string, string> = {}) {
  return new Request(`${PROD}${path}`, { headers });
}

function headerObject(init: RequestInit): Record<string, string> {
  return Object.fromEntries(new Headers(init.headers).entries());
}

afterEach(async () => {
  for (const res of seen.splice(0)) {
    const text = await res.text();
    expect(text).not.toContain(KEY);
    for (const [name, value] of res.headers) {
      expect(`${name}: ${value}`).not.toContain(KEY);
    }
  }
});

describe('constants', () => {
  it('targets the CurseForge API with a fixed user agent', () => {
    expect(CF_API).toBe('https://api.curseforge.com');
    expect(UPSTREAM_UA).toBe('modsync/1.0 (+https://mc-mod-updater.vercel.app)');
  });
});

describe('GET /api/cf/status', () => {
  it('reports enabled when a key is configured', async () => {
    const { call, calls } = setup();
    const res = await call(get('/api/cf/status'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true });
    expect(calls).toHaveLength(0);
  });

  it('reports disabled without a key', async () => {
    const { call } = setup({ apiKey: null });
    const res = await call(get('/api/cf/status'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: false });
  });

  it('reports disabled with an empty key', async () => {
    const { call } = setup({ apiKey: '' });
    expect(await (await call(get('/api/cf/status'))).json()).toEqual({ enabled: false });
  });

  it('skips the origin check', async () => {
    const { call } = setup();
    const res = await call(get('/api/cf/status', { origin: 'https://evil.com', 'sec-fetch-site': 'cross-site' }));
    expect(res.status).toBe(200);
  });

  it('other routes without a key return 503 not_configured', async () => {
    const { call, calls } = setup({ apiKey: null });
    for (const [path, body] of [
      ['/api/cf/fingerprints', { fingerprints: [1] }],
      ['/api/cf/mods', { modIds: [1] }],
      ['/api/cf/files', { fileIds: [1] }],
    ] as const) {
      const res = await call(post(path, body));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'not_configured' });
    }
    expect(calls).toHaveLength(0);
  });
});

describe('POST routes forward a rebuilt request', () => {
  it('fingerprints: one upstream POST with only the fixed headers and a re-serialized body', async () => {
    const { call, calls } = setup({ respond: () => json(200, { data: { exactMatches: [] } }) });
    const res = await call(post('/api/cf/fingerprints', { fingerprints: [1, 4294967295] }, {
      cookie: 'session=abc',
      'x-forwarded-for': '1.2.3.4',
      authorization: 'Bearer x',
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { exactMatches: [] } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.curseforge.com/v1/fingerprints/432');
    expect(calls[0].init.method).toBe('POST');
    expect(headerObject(calls[0].init)).toEqual({
      'x-api-key': KEY,
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': UPSTREAM_UA,
    });
    expect(calls[0].init.body).toBe('{"fingerprints":[1,4294967295]}');
  });

  it('does not follow upstream redirects (the key header would travel with them)', async () => {
    const { call, calls } = setup();
    await call(post('/api/cf/fingerprints', { fingerprints: [1] }));
    expect(calls[0].init.redirect).toBe('error');
  });

  it('mods: adds filterPcOnly', async () => {
    const { call, calls } = setup();
    const res = await call(post('/api/cf/mods', { modIds: [238222] }));
    expect(res.status).toBe(200);
    expect(calls[0].url).toBe('https://api.curseforge.com/v1/mods');
    expect(calls[0].init.body).toBe('{"modIds":[238222],"filterPcOnly":true}');
  });

  it('files: goes to /v1/mods/files', async () => {
    const { call, calls } = setup();
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(200);
    expect(calls[0].url).toBe('https://api.curseforge.com/v1/mods/files');
    expect(calls[0].init.body).toBe('{"fileIds":[1]}');
  });

  it('re-serializes from parsed values, not the raw body', async () => {
    const { call, calls } = setup();
    await call(post('/api/cf/files', '{ "fileIds" : [ 1.0, 2 ] }'));
    expect(calls[0].init.body).toBe('{"fileIds":[1,2]}');
  });

  it('accepts a charset parameter on the content type', async () => {
    const { call } = setup();
    const res = await call(post('/api/cf/files', { fileIds: [1] }, { 'content-type': 'application/json; charset=utf-8' }));
    expect(res.status).toBe(200);
  });
});

describe('validation', () => {
  const bad: [string, string | object][] = [
    ['/api/cf/fingerprints', { fingerprints: [1.5] }],
    ['/api/cf/fingerprints', { fingerprints: [-1] }],
    ['/api/cf/fingerprints', { fingerprints: [4294967296] }],
    ['/api/cf/fingerprints', { fingerprints: [] }],
    ['/api/cf/fingerprints', { fingerprints: Array.from({ length: 1001 }, (_, i) => i) }],
    ['/api/cf/fingerprints', { fingerprints: [1], extra: 1 }],
    ['/api/cf/fingerprints', { fingerprints: '1' }],
    ['/api/cf/fingerprints', { fingerprints: [null] }],
    ['/api/cf/fingerprints', { modIds: [1] }],
    ['/api/cf/fingerprints', {}],
    ['/api/cf/fingerprints', [1]],
    ['/api/cf/fingerprints', 'null'],
    ['/api/cf/fingerprints', '42'],
    ['/api/cf/fingerprints', '{"__proto__":[1],"fingerprints":[1]}'],
    ['/api/cf/mods', { modIds: [0] }],
    ['/api/cf/mods', { modIds: ['1'] }],
    ['/api/cf/mods', { modIds: [9007199254740992] }],
    ['/api/cf/mods', { modIds: [1], filterPcOnly: false }],
    ['/api/cf/files', { fileIds: [-5] }],
    ['/api/cf/files', { fileIds: [true] }],
    ['/api/cf/files', '{"fileIds":[1]'],
    ['/api/cf/files', ''],
  ];

  it.each(bad)('%s %j returns 400 invalid_input', async (path, body) => {
    const { call, calls } = setup();
    const res = await call(post(path, body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_input' });
    expect(calls).toHaveLength(0);
  });

  it('accepts exactly 1,000 items and the uint32 bounds', async () => {
    const { call, calls } = setup();
    const res = await call(post('/api/cf/fingerprints', { fingerprints: [0, ...Array.from({ length: 998 }, (_, i) => i + 1), 4294967295] }));
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('rejects invalid UTF-8', async () => {
    const { call } = setup();
    const req = new Request(`${PROD}/api/cf/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: PROD },
      body: new Uint8Array([0x7b, 0xff, 0x7d]),
    });
    expect((await call(req)).status).toBe(400);
  });
});

describe('body size and content type', () => {
  it('a body over 65,536 bytes returns 413', async () => {
    const { call, calls } = setup();
    const body = JSON.stringify({ fileIds: [1] }) + ' '.repeat(65_537);
    const res = await call(post('/api/cf/files', body));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(calls).toHaveLength(0);
  });

  it('a body of exactly 65,536 bytes is read', async () => {
    const { call } = setup();
    const head = JSON.stringify({ fileIds: [1] });
    const res = await call(post('/api/cf/files', head + ' '.repeat(65_536 - head.length)));
    expect(res.status).toBe(200);
  });

  it('a Content-Length over the limit returns 413 without reading', async () => {
    const { call } = setup();
    const req = post('/api/cf/files', { fileIds: [1] }, { 'content-length': '70000' });
    expect((await call(req)).status).toBe(413);
  });

  it('enforces the cap on the bytes read, not just the header', async () => {
    const { call } = setup();
    const chunk = new TextEncoder().encode(' '.repeat(16_384));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 10) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const req = new Request(`${PROD}/api/cf/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: PROD, 'content-length': '10' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    const res = await call(req);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(10);
  });

  it.each([
    ['text/plain', 'text/plain'],
    ['application/jsonx', 'application/jsonx'],
    ['form', 'application/x-www-form-urlencoded'],
  ])('content-type %s returns 415', async (_, type) => {
    const { call, calls } = setup();
    const res = await call(post('/api/cf/files', { fileIds: [1] }, { 'content-type': type }));
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
    expect(calls).toHaveLength(0);
  });

  it('a missing content-type returns 415', async () => {
    const { call } = setup();
    const req = new Request(`${PROD}/api/cf/files`, {
      method: 'POST',
      headers: { origin: PROD },
      body: new Uint8Array(new TextEncoder().encode('{"fileIds":[1]}')),
    });
    expect(req.headers.get('content-type')).toBeNull();
    expect((await call(req)).status).toBe(415);
  });
});

describe('routing', () => {
  it.each([
    ['GET', '/api/cf/fingerprints'],
    ['PUT', '/api/cf/mods'],
    ['POST', '/api/cf/status'],
    ['GET', '/api/cf/anything'],
    ['POST', '/api/cf/anything'],
    ['GET', '/api/cf/../x'],
    ['POST', '/api/cf/files/'],
    ['POST', '/api/cf/Files'],
    ['POST', '/api/cf/%66iles'],
    ['GET', '/api/cf/status/'],
    ['GET', '/api/cf'],
    ['GET', '/api/cf/v1/mods/1'],
  ])('%s %s returns 404', async (method, path) => {
    const { call, calls } = setup();
    const init: RequestInit = { method, headers: { origin: PROD, 'content-type': 'application/json' } };
    if (method !== 'GET') init.body = '{"fileIds":[1]}';
    const res = await call(new Request(`${PROD}${path}`, init));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(calls).toHaveLength(0);
  });
});

describe('origin check', () => {
  it('https://evil.com returns 403 forbidden', async () => {
    const { call, calls } = setup();
    const res = await call(post('/api/cf/files', { fileIds: [1] }, { origin: 'https://evil.com' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(calls).toHaveLength(0);
  });

  it('no Origin and no Sec-Fetch-Site returns 403', async () => {
    const { call } = setup();
    const req = new Request(`${PROD}/api/cf/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"fileIds":[1]}',
    });
    expect((await call(req)).status).toBe(403);
  });

  it('Sec-Fetch-Site: same-origin with no Origin passes', async () => {
    const { call } = setup();
    const req = new Request(`${PROD}/api/cf/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      body: '{"fileIds":[1]}',
    });
    expect((await call(req)).status).toBe(200);
  });

  it('the production origin passes in every environment', () => {
    for (const env of ['production', 'preview', 'development', undefined]) {
      expect(isAllowedOrigin(PROD, null, env)).toBe(true);
    }
  });

  it('preview origins pass only in preview', () => {
    expect(isAllowedOrigin(PREVIEW, null, 'preview')).toBe(true);
    expect(isAllowedOrigin(PREVIEW, null, 'development')).toBe(false);
    expect(isAllowedOrigin(PREVIEW, null, 'production')).toBe(false);
  });

  it('localhost passes only in development', () => {
    expect(isAllowedOrigin('http://localhost:5173', null, 'development')).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173', null, 'preview')).toBe(false);
    expect(isAllowedOrigin('http://localhost:5173', null, 'production')).toBe(false);
  });

  it('an unset VERCEL_ENV fails closed to production rules', () => {
    expect(isAllowedOrigin(PROD, null, undefined)).toBe(true);
    expect(isAllowedOrigin(null, 'same-origin', undefined)).toBe(true);
    expect(isAllowedOrigin(PREVIEW, null, undefined)).toBe(false);
    expect(isAllowedOrigin('http://localhost:5173', null, undefined)).toBe(false);
    expect(isAllowedOrigin(PREVIEW, null, '')).toBe(false);
    expect(isAllowedOrigin('http://localhost:5173', null, 'Development')).toBe(false);
  });

  it.each([
    'https://evil.com',
    'null',
    'http://mc-mod-updater.vercel.app',
    'https://mc-mod-updater.vercel.app.evil.com',
    'https://mc-mod-updater.vercel.app:8443',
    'https://evil-mc-mod-updater.vercel.app',
    'https://mc-mod-updater-.vercel.app',
    'https://mc-mod-updater-GIT.vercel.app',
    'https://mc-mod-updater-x.vercel.app/',
    'https://localhost:5173',
    'http://localhost.evil.com:5173',
  ])('rejects %s outside production too', (origin) => {
    expect(isAllowedOrigin(origin, null, 'development')).toBe(false);
    expect(isAllowedOrigin(origin, null, 'preview')).toBe(false);
  });

  it('a foreign Origin is rejected even with Sec-Fetch-Site: same-origin', () => {
    expect(isAllowedOrigin('https://evil.com', 'same-origin', 'production')).toBe(false);
  });

  it('Sec-Fetch-Site other than same-origin is rejected without an Origin', () => {
    for (const site of ['same-site', 'cross-site', 'none', null]) {
      expect(isAllowedOrigin(null, site, 'production')).toBe(false);
    }
  });

  it('wires vercelEnv into the handler', async () => {
    const prod = setup({ vercelEnv: 'production' });
    expect((await prod.call(post('/api/cf/files', { fileIds: [1] }, { origin: PREVIEW }))).status).toBe(403);
    const preview = setup({ vercelEnv: 'preview' });
    expect((await preview.call(post('/api/cf/files', { fileIds: [1] }, { origin: PREVIEW }))).status).toBe(200);
  });
});

describe('upstream response hygiene', () => {
  it('an upstream 500 becomes 502 upstream_unavailable with no upstream text', async () => {
    const { call } = setup({ respond: () => new Response('secret stack', { status: 500 }) });
    const res = await call(post('/api/cf/mods', { modIds: [1] }));
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'upstream_unavailable' });
    expect(text).not.toContain('secret');
  });

  it('a network error becomes 502 upstream_unavailable', async () => {
    const { call } = setup({ respond: () => { throw new TypeError('fetch failed: ' + KEY); } });
    const res = await call(post('/api/cf/mods', { modIds: [1] }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream_unavailable' });
  });

  it('drops upstream headers', async () => {
    const { call } = setup({
      respond: () => json(200, { data: [] }, { 'set-cookie': 'a=b', 'x-upstream': '1', 'access-control-allow-origin': '*' }),
    });
    const res = await call(post('/api/cf/mods', { modIds: [1] }));
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('x-upstream')).toBeNull();
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('passes a 4xx status and JSON body through', async () => {
    const { call } = setup({ respond: () => json(404, { error: 'Not found' }) });
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  it('a 4xx with a non-JSON body returns the status with upstream_error', async () => {
    const { call } = setup({ respond: () => new Response('<html>denied</html>', { status: 403 }) });
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'upstream_error' });
  });

  it('a 2xx with a non-JSON body becomes 502', async () => {
    const { call } = setup({ respond: () => new Response('<html>ok</html>', { status: 200 }) });
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream_unavailable' });
  });

  it('a 3xx is not passed through', async () => {
    const { call } = setup({ respond: () => new Response(null, { status: 302, headers: { location: 'https://evil.com' } }) });
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(502);
    expect(res.headers.get('location')).toBeNull();
  });

  it('never echoes an upstream body that contains the key', async () => {
    const { call } = setup({ respond: () => json(400, { error: `bad key ${KEY}` }) });
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'upstream_error' });
  });

  it('never echoes a key hidden behind JSON escapes', async () => {
    // `\u0024` is `$`: the raw text doesn't contain the key, the parsed string does.
    const escaped = KEY.replaceAll('$', String.raw`\u0024`);
    expect(escaped).not.toContain(KEY);
    const { call } = setup({
      respond: () => new Response(`{"error":"bad key ${escaped}"}`, { status: 400, headers: { 'content-type': 'application/json' } }),
    });
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toEqual({ error: 'upstream_error' });
  });

  it('an upstream that never resolves returns 504 after timeoutMs', async () => {
    const { call } = setup({ timeoutMs: 50, respond: () => new Promise<Response>(() => {}) });
    const started = Date.now();
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'upstream_timeout' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('a body that stalls after the headers also times out', async () => {
    const { call } = setup({
      timeoutMs: 50,
      respond: () => new Response(new ReadableStream({ start() {} }), { status: 200 }),
    });
    const res = await call(post('/api/cf/files', { fileIds: [1] }));
    expect(res.status).toBe(504);
  });

  it('passes an abort signal upstream', async () => {
    const { call, calls } = setup();
    await call(post('/api/cf/files', { fileIds: [1] }));
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it('every response carries no-store, nosniff and a JSON content type', async () => {
    const { call } = setup({ respond: () => json(200, { data: [] }) });
    const responses = [
      await call(get('/api/cf/status')),
      await call(post('/api/cf/mods', { modIds: [1] })),
      await call(post('/api/cf/mods', { modIds: [0] })),
      await call(post('/api/cf/mods', { modIds: [1] }, { origin: 'https://evil.com' })),
      await call(post('/api/cf/mods', { modIds: [1] }, { 'content-type': 'text/plain' })),
      await call(get('/api/cf/nope')),
      await call(post('/api/cf/mods', '{"modIds":[1]}' + ' '.repeat(70_000))),
    ];
    for (const res of responses) {
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-type')).toBe('application/json');
    }
  });
});

describe('logging', () => {
  it('log receives only {route, status, ms}', async () => {
    const { call, logs } = setup();
    await call(post('/api/cf/fingerprints', { fingerprints: [123456789] }));
    await call(get('/api/cf/status'));
    await call(post('/api/cf/mods', { modIds: [987654321] }, { origin: 'https://evil.com' }));
    await call(get('/api/cf/987654321'));
    expect(logs).toHaveLength(4);
    for (const entry of logs) {
      expect(Object.keys(entry as object).sort()).toEqual(['ms', 'route', 'status']);
      const e = entry as { route: unknown; status: unknown; ms: unknown };
      expect(typeof e.route).toBe('string');
      expect(typeof e.status).toBe('number');
      expect(typeof e.ms).toBe('number');
      expect(JSON.stringify(entry)).not.toMatch(/123456789|987654321/);
    }
    expect(logs[0]).toMatchObject({ route: '/api/cf/fingerprints', status: 200 });
    expect(logs[1]).toMatchObject({ route: '/api/cf/status', status: 200 });
    expect(logs[2]).toMatchObject({ route: '/api/cf/mods', status: 403 });
    expect(logs[3]).toMatchObject({ route: 'unknown', status: 404 });
  });
});
