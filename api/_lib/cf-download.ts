/**
 * CurseForge download relay (spec §4 "Download relay"). CurseForge's CDN sends
 * no CORS headers, so jars are streamed through here.
 *
 * SSRF guard: the CDN URL comes only from the CurseForge API, looked up by a
 * validated file ID, never from the client. It and every redirect must be
 * `https:` on an allowed host, with no userinfo and the default port. The CDN
 * request carries neither the key nor any client header.
 *
 * cf-proxy imports this module back for its route table, so nothing here may
 * use a cf-proxy binding while the module is being evaluated.
 */
import {
  DEFAULT_TIMEOUT_MS,
  UPSTREAM_UA,
  errorResponse,
  postUpstream,
  upstreamFailure,
  withTimeout,
  type ConfiguredEnv,
  type ProxyEnv,
} from './cf-proxy';

export const ALLOWED_CDN_HOSTS: readonly string[] = ['mediafilez.forgecdn.net', 'edge.forgecdn.net'];
export const MAX_DOWNLOAD = 256 * 1024 * 1024;
const MAX_REDIRECTS = 2;
const MAX_FILE_NAME = 200;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Characters outside `[A-Za-z0-9._+-]` become `_`; at most 200 chars; empty becomes `mod.jar`. */
export function sanitizeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._+-]/g, '_').slice(0, MAX_FILE_NAME) || 'mod.jar';
}

/** The query must be exactly one `fileId` holding a positive safe integer in plain digits; else null. */
export function parseFileIdQuery(params: URLSearchParams): number | null {
  const entries = [...params];
  if (entries.length !== 1) return null;
  const [key, value] = entries[0];
  if (key !== 'fileId' || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

/** Parses `raw` (relative to `base`, for a redirect) and returns it only if it passes the SSRF guard. */
function parseCdnUrl(raw: string, base?: URL): URL | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  const allowed =
    url.protocol === 'https:' &&
    ALLOWED_CDN_HOSTS.includes(url.hostname) &&
    url.username === '' &&
    url.password === '' &&
    url.port === '';
  return allowed ? url : null;
}

type Result<T> = { ok: true; value: T } | { ok: false; response: Response };

const unavailable = () => errorResponse(502, 'upstream_unavailable');
const fail = (response: Response) => ({ ok: false, response }) as const;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Looks the file up on the CurseForge API: 404 if absent, 403 if its author disallows distribution. */
async function lookupFile(fileId: number, env: ConfiguredEnv): Promise<Result<{ downloadUrl: string; fileName: string }>> {
  let result;
  try {
    result = await postUpstream(env, '/v1/mods/files', { fileIds: [fileId] });
  } catch (e) {
    return fail(upstreamFailure(e));
  }
  if (result.status < 200 || result.status >= 300 || !result.parsed) return fail(unavailable());
  const data = isRecord(result.json) ? result.json.data : undefined;
  if (!Array.isArray(data)) return fail(unavailable());
  const file: unknown = data.find((f) => isRecord(f) && f.id === fileId);
  if (!isRecord(file)) return fail(errorResponse(404, 'not_found'));
  if (file.downloadUrl === null) return fail(errorResponse(403, 'distribution_disallowed'));
  if (typeof file.downloadUrl !== 'string') return fail(unavailable());
  return { ok: true, value: { downloadUrl: file.downloadUrl, fileName: typeof file.fileName === 'string' ? file.fileName : '' } };
}

function discard(res: Response): void {
  res.body?.cancel().catch(() => {});
}

/**
 * GETs `start`, following at most MAX_REDIRECTS redirects, each re-checked by
 * the SSRF guard. Only the wait for response headers is under the timeout.
 */
async function fetchCdn(start: URL, env: ProxyEnv): Promise<Result<Response>> {
  // Called unbound: Web `fetch` throws "Illegal invocation" when called as `env.fetch(...)`.
  const doFetch = env.fetch;
  let url = start;
  for (let redirects = 0; ; redirects++) {
    // Not the timeout's own signal: it would still fire later and cut the body mid-stream.
    const abort = new AbortController();
    let res: Response;
    try {
      res = await withTimeout(env.timeoutMs ?? DEFAULT_TIMEOUT_MS, () =>
        doFetch(url.href, {
          method: 'GET',
          headers: { accept: '*/*', 'user-agent': UPSTREAM_UA },
          redirect: 'manual',
          signal: abort.signal,
        }),
      );
    } catch (e) {
      abort.abort();
      return fail(upstreamFailure(e));
    }
    if (!REDIRECT_STATUSES.has(res.status)) return { ok: true, value: res };
    discard(res);
    const location = res.headers.get('location');
    const next = location === null || redirects === MAX_REDIRECTS ? null : parseCdnUrl(location, url);
    if (next === null) return fail(unavailable());
    url = next;
  }
}

/** The byte length the body will have, when the upstream states it and the body isn't re-encoded on the way. */
function declaredLength(headers: Headers): number | null {
  const encoding = headers.get('content-encoding');
  if (encoding !== null && encoding.trim().toLowerCase() !== 'identity') return null;
  const value = headers.get('content-length');
  return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}

/** Passes bytes through, erroring the stream once it exceeds `expected` (or MAX_DOWNLOAD), or ends short of it. */
function byteLimit(expected: number | null): TransformStream<Uint8Array, Uint8Array> {
  const limit = expected ?? MAX_DOWNLOAD;
  let total = 0;
  return new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > limit) controller.error(new Error('download is larger than expected'));
      else controller.enqueue(chunk);
    },
    flush(controller) {
      if (expected !== null && total < expected) controller.error(new Error('download ended early'));
    },
  });
}

/** Looks up `fileId` with the key, then streams the jar from the CurseForge CDN. */
export async function relayDownload(fileId: number, env: ProxyEnv): Promise<Response> {
  const apiKey = env.apiKey;
  if (!apiKey) return errorResponse(503, 'not_configured');
  const file = await lookupFile(fileId, { ...env, apiKey });
  if (!file.ok) return file.response;
  const start = parseCdnUrl(file.value.downloadUrl);
  if (start === null) return unavailable();
  const fetched = await fetchCdn(start, env);
  if (!fetched.ok) return fetched.response;
  const upstream = fetched.value;
  const expected = declaredLength(upstream.headers);
  if (upstream.status !== 200 || upstream.body === null || (expected !== null && expected > MAX_DOWNLOAD)) {
    discard(upstream);
    return unavailable();
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/java-archive',
    'Content-Disposition': `attachment; filename="${sanitizeFileName(file.value.fileName)}"`,
    'X-Content-Type-Options': 'nosniff',
    // CurseForge file IDs are immutable, so caches may serve repeats; the edge keeps them only a day so
    // an author's withdrawal stops the relay soon. A body of unknown length could be cut short, so it isn't cached.
    'Cache-Control': expected !== null ? 'public, max-age=31536000, s-maxage=86400, immutable' : 'no-store',
  };
  if (expected !== null) headers['Content-Length'] = String(expected);
  return new Response(upstream.body.pipeThrough(byteLimit(expected)), { status: 200, headers });
}
