/**
 * CurseForge API proxy (spec §4). Not a general proxy: a fixed table of
 * operations, each rebuilding its upstream request from validated values and
 * adding the secret key server-side. Nothing from a request or response body,
 * and no header, is ever logged.
 */
import { APP_NAME, APP_ORIGIN } from '../../src/brand';
import { parseFileIdQuery, relayDownload } from './cf-download';

export const CF_API = 'https://api.curseforge.com';
export const UPSTREAM_UA = `${APP_NAME}/1.0 (+${APP_ORIGIN})`;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const MAX_BODY_BYTES = 65_536;
const MAX_ITEMS = 1_000;

export interface ProxyEnv {
  apiKey: string | undefined;
  fetch: typeof fetch;
  vercelEnv: string | undefined;
  timeoutMs?: number;
  log: (e: { route: string; status: number; ms: number }) => void;
}

/** The env a guarded route sees: the key is known to be configured. */
export type ConfiguredEnv = ProxyEnv & { apiKey: string };

export type ErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'distribution_disallowed'
  | 'unsupported_media_type'
  | 'payload_too_large'
  | 'invalid_input'
  | 'not_configured'
  | 'upstream_error'
  | 'upstream_unavailable'
  | 'upstream_timeout';

const RESPONSE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Type': 'application/json',
} as const;

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: RESPONSE_HEADERS });
}

export function errorResponse(status: number, error: ErrorCode): Response {
  return jsonResponse(status, { error });
}

// ---------------------------------------------------------------------------
// Origin check

const PREVIEW_ORIGIN = /^https:\/\/mc-mod-updater(-[a-z0-9-]+)?\.vercel\.app$/;
const LOCAL_ORIGIN = /^http:\/\/localhost:\d{1,5}$/;

/**
 * Production always passes; this project's preview URLs pass only in preview;
 * localhost passes only in local development. Any other `vercelEnv`, unset
 * included, gets production rules (fail closed). Without an Origin, only
 * `Sec-Fetch-Site: same-origin` passes.
 */
export function isAllowedOrigin(origin: string | null, secFetchSite: string | null, vercelEnv: string | undefined): boolean {
  if (origin === null) return secFetchSite === 'same-origin';
  if (origin === APP_ORIGIN) return true;
  if (vercelEnv === 'preview' && PREVIEW_ORIGIN.test(origin)) return true;
  if (vercelEnv === 'development' && LOCAL_ORIGIN.test(origin)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Upstream calls

export class UpstreamTimeout extends Error {}

/**
 * Runs `work` under `AbortSignal.timeout(ms)` and rejects with
 * `UpstreamTimeout` once it fires, even if `work` ignores the signal.
 */
export async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(ms);
  let detach = () => {};
  const timedOut = new Promise<never>((_, reject) => {
    const onAbort = () => reject(new UpstreamTimeout());
    signal.addEventListener('abort', onAbort, { once: true });
    detach = () => signal.removeEventListener('abort', onAbort);
  });
  try {
    return await Promise.race([work(signal), timedOut]);
  } catch (e) {
    throw signal.aborted ? new UpstreamTimeout() : e;
  } finally {
    detach();
  }
}

/** The only headers ever sent upstream. */
export function upstreamHeaders(apiKey: string): Record<string, string> {
  return {
    'x-api-key': apiKey,
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': UPSTREAM_UA,
  };
}

export interface UpstreamResult {
  status: number;
  /** False when the body isn't JSON (or mentions the key, which is never echoed). */
  parsed: boolean;
  json: unknown;
}

/**
 * POSTs `body` to `CF_API + path` and reads the whole JSON body within the
 * timeout. Rejects with `UpstreamTimeout`, or any other error on network failure.
 */
export async function postUpstream(env: ConfiguredEnv, path: string, body: unknown): Promise<UpstreamResult> {
  // Called unbound: Web `fetch` throws "Illegal invocation" when called as `env.fetch(...)`.
  const doFetch = env.fetch;
  return withTimeout(env.timeoutMs ?? DEFAULT_TIMEOUT_MS, async (signal) => {
    const res = await doFetch(`${CF_API}${path}`, {
      method: 'POST',
      headers: upstreamHeaders(env.apiKey),
      body: JSON.stringify(body),
      // Never follow: a redirect would carry the x-api-key header along.
      redirect: 'error',
      signal,
    });
    const text = await res.text();
    const withheld = { status: res.status, parsed: false, json: undefined };
    if (text.includes(env.apiKey)) return withheld;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return withheld;
    }
    // JSON escapes (`\u0024`, `\/`) can hide the key from the raw text; check what would be sent.
    if (JSON.stringify(json).includes(env.apiKey)) return withheld;
    return { status: res.status, parsed: true, json };
  });
}

/** Maps a thrown upstream failure to 504 (timeout) or 502 (anything else). */
export function upstreamFailure(e: unknown): Response {
  return e instanceof UpstreamTimeout ? errorResponse(504, 'upstream_timeout') : errorResponse(502, 'upstream_unavailable');
}

/** 2xx and 4xx pass through as status + re-serialized JSON; everything else is 502. */
function toClientResponse({ status, parsed, json }: UpstreamResult): Response {
  if (status >= 200 && status < 300 && parsed) return jsonResponse(status, json);
  if (status >= 400 && status < 500) return parsed ? jsonResponse(status, json) : errorResponse(status, 'upstream_error');
  return errorResponse(502, 'upstream_unavailable');
}

// ---------------------------------------------------------------------------
// Request body

function isJsonContentType(value: string | null): boolean {
  return value !== null && value.split(';')[0].trim().toLowerCase() === 'application/json';
}

/** Reads at most `max` bytes; null when the body is larger. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

type JsonBody = { ok: true; value: unknown } | { ok: false; response: Response };

/** Content type (415), size by header and by bytes read (413), UTF-8 JSON (400). */
async function readJsonBody(req: Request): Promise<JsonBody> {
  if (!isJsonContentType(req.headers.get('content-type'))) {
    return { ok: false, response: errorResponse(415, 'unsupported_media_type') };
  }
  if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) {
    return { ok: false, response: errorResponse(413, 'payload_too_large') };
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readCapped(req.body, MAX_BODY_BYTES);
  } catch {
    return { ok: false, response: errorResponse(400, 'invalid_input') };
  }
  if (bytes === null) return { ok: false, response: errorResponse(413, 'payload_too_large') };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown };
  } catch {
    return { ok: false, response: errorResponse(400, 'invalid_input') };
  }
}

// ---------------------------------------------------------------------------
// Validation

const isUint32 = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffff_ffff;
const isPositiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** `{ [key]: item[] }` with exactly that one key and 1–1,000 valid items, else null. */
function parseList(value: unknown, key: string, isItem: (v: unknown) => v is number): number[] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== key) return null;
  const list: unknown = (value as Record<string, unknown>)[key];
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_ITEMS || !list.every(isItem)) return null;
  return list;
}

// ---------------------------------------------------------------------------
// Routes

export interface Route {
  method: 'GET' | 'POST';
  /** Runs after the origin and key checks have passed. */
  handle: (req: Request, env: ConfiguredEnv) => Promise<Response>;
}

/** A bulk POST route: validated `{ [key]: number[] }` re-serialized to one upstream POST. */
function bulkRoute(key: string, upstreamPath: string, isItem: (v: unknown) => v is number, extra: Record<string, unknown> = {}): Route {
  return {
    method: 'POST',
    async handle(req, env) {
      const body = await readJsonBody(req);
      if (!body.ok) return body.response;
      const list = parseList(body.value, key, isItem);
      if (list === null) return errorResponse(400, 'invalid_input');
      try {
        return toClientResponse(await postUpstream(env, upstreamPath, { [key]: list, ...extra }));
      } catch (e) {
        return upstreamFailure(e);
      }
    },
  };
}

export const STATUS_PATH = '/api/cf/status';

/** Guarded routes, keyed by exact pathname. */
export const ROUTES: Readonly<Record<string, Route>> = {
  '/api/cf/fingerprints': bulkRoute('fingerprints', '/v1/fingerprints/432', isUint32),
  '/api/cf/mods': bulkRoute('modIds', '/v1/mods', isPositiveId, { filterPcOnly: true }),
  '/api/cf/files': bulkRoute('fileIds', '/v1/mods/files', isPositiveId),
  '/api/cf/download': {
    method: 'GET',
    handle: async (req, env) => {
      const fileId = parseFileIdQuery(new URL(req.url).searchParams);
      return fileId === null ? errorResponse(400, 'invalid_input') : relayDownload(fileId, env);
    },
  },
};

async function dispatch(req: Request, env: ProxyEnv, path: string): Promise<{ route: string; response: Response }> {
  if (path === STATUS_PATH) {
    const response = req.method === 'GET' ? jsonResponse(200, { enabled: Boolean(env.apiKey) }) : errorResponse(404, 'not_found');
    return { route: STATUS_PATH, response };
  }
  if (!Object.hasOwn(ROUTES, path)) return { route: 'unknown', response: errorResponse(404, 'not_found') };
  const route = ROUTES[path];
  if (req.method !== route.method) return { route: path, response: errorResponse(404, 'not_found') };
  if (!isAllowedOrigin(req.headers.get('origin'), req.headers.get('sec-fetch-site'), env.vercelEnv)) {
    return { route: path, response: errorResponse(403, 'forbidden') };
  }
  const apiKey = env.apiKey;
  if (!apiKey) return { route: path, response: errorResponse(503, 'not_configured') };
  return { route: path, response: await route.handle(req, { ...env, apiKey }) };
}

export function createCfHandler(env: ProxyEnv): (req: Request) => Promise<Response> {
  return async (req) => {
    const started = Date.now();
    // `route` is always a fixed string from this file, never client input.
    const { route, response } = await dispatch(req, env, new URL(req.url).pathname);
    env.log({ route, status: response.status, ms: Date.now() - started });
    return response;
  };
}
