import type { Page, Request, Route } from '@playwright/test';
import { catalog, GAME_VERSIONS, projectOfJar, type MrVersion, type ScenarioName } from './scenarios.ts';

export interface MockOptions {
  scenario: ScenarioName;
  /** A jar in the scenario's folder; downloads of its project's builds come back with one byte flipped. */
  corruptDownload?: string;
}

export interface ModrinthMock {
  /** The scenario's mods folder (file name → bytes), for installFolder. */
  jars: Record<string, Uint8Array>;
  /** Changes (or with no argument, clears) the jar whose downloads are corrupted. */
  setCorruptDownload(jar?: string): void;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

// 1×1 transparent PNG, served for every project icon.
const ICON = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

interface UpdateBody { hashes: string[]; loaders: string[]; game_versions: string[]; version_types?: string[] }

function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });
}

/** Newest build of the hash's project matching the request's loaders, game versions and channels. */
function newestCompatible(version: MrVersion, body: UpdateBody): MrVersion | null {
  const types = body.version_types ?? ['release', 'beta', 'alpha'];
  const matches = catalog().versionsByProject.get(version.project_id)!.filter((v) =>
    v.loaders.some((l) => body.loaders.includes(l)) &&
    v.game_versions.some((g) => body.game_versions.includes(g)) &&
    types.includes(v.version_type));
  matches.sort((a, b) => Date.parse(b.date_published) - Date.parse(a.date_published));
  return matches[0] ?? null;
}

function api(request: Request, route: Route): Promise<void> {
  const { projects, versionBySha1 } = catalog();
  const url = new URL(request.url());
  const path = url.pathname.replace(/^\/v2/, '');
  const method = request.method();

  if (method === 'POST' && path === '/version_files') {
    const { hashes } = request.postDataJSON() as { hashes: string[] };
    const found = hashes.flatMap((h) => {
      const v = versionBySha1.get(h.toLowerCase());
      return v ? [[h, v] as const] : [];
    });
    return json(route, Object.fromEntries(found));
  }
  if (method === 'POST' && path === '/version_files/update') {
    const body = request.postDataJSON() as UpdateBody;
    const found = body.hashes.flatMap((h) => {
      const current = versionBySha1.get(h.toLowerCase());
      const newest = current ? newestCompatible(current, body) : null;
      return newest ? [[h, newest] as const] : [];
    });
    return json(route, Object.fromEntries(found));
  }
  if (method === 'GET' && path === '/projects') {
    const ids = JSON.parse(url.searchParams.get('ids') ?? '[]') as string[];
    return json(route, ids.flatMap((id) => projects.get(id) ?? []));
  }
  if (method === 'GET' && path === '/tag/game_version') return json(route, GAME_VERSIONS);
  return json(route, { error: 'not_found', description: `No mock for ${method} ${url.pathname}` }, 404);
}

/**
 * Routes `api.modrinth.com` and `cdn.modrinth.com` to the fake catalog in scenarios.ts, and
 * `/api/cf/status` to `{ enabled: false }`. Lookups answer per request body, like Modrinth:
 * `version_files/update` filters by `loaders`, `game_versions` and `version_types`.
 */
export async function mockModrinth(page: Page, opts: MockOptions): Promise<ModrinthMock> {
  const { files, folders } = catalog();
  let corruptProject: string | null = null;
  const setCorruptDownload = (jar?: string) => {
    corruptProject = jar === undefined ? null : projectOfJar(opts.scenario, jar);
    if (jar !== undefined && corruptProject === null) throw new Error(`${jar} has no Modrinth builds to corrupt`);
  };
  setCorruptDownload(opts.corruptDownload);

  await page.route('https://api.modrinth.com/**', (route, request) =>
    request.method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: CORS }) : api(request, route));

  await page.route('https://cdn.modrinth.com/**', (route, request) => {
    const path = decodeURIComponent(new URL(request.url()).pathname);
    if (path.endsWith('/icon.png')) {
      return route.fulfill({ status: 200, headers: CORS, contentType: 'image/png', body: ICON });
    }
    const file = files.get(path);
    if (!file) return route.fulfill({ status: 404, headers: CORS });
    const body = Buffer.from(file.bytes);
    if (file.projectId === corruptProject) body[body.length - 1] ^= 0xff;
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/java-archive', body });
  });

  await page.route('**/api/cf/status', (route) => json(route, { enabled: false }));

  return { jars: { ...folders[opts.scenario] }, setCorruptDownload };
}

export interface CurseForgeOptions {
  /** What `/api/cf/status` reports. When false, the other CurseForge routes answer 503. */
  enabled: boolean;
  /** `/api/cf/fingerprints` answers 502, as when CurseForge is down. */
  failFingerprints?: boolean;
}

const cfJson = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(body) });

/**
 * Routes the app's `/api/cf/*` calls to the fake CurseForge data in scenarios.ts, answering in
 * CurseForge's response shapes. Register it after `mockModrinth`, whose `/api/cf/status` route it overrides.
 */
export async function mockCurseForge(page: Page, opts: CurseForgeOptions): Promise<void> {
  const { cf } = catalog();
  await page.route((url) => url.pathname.startsWith('/api/cf/'), (route, request) => {
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/api/cf/status') return cfJson(route, { enabled: opts.enabled });
    if (!opts.enabled) return cfJson(route, { error: 'not_configured' }, 503);

    if (request.method() === 'GET' && path === '/api/cf/download') {
      const bytes = cf.bytes.get(Number(url.searchParams.get('fileId')));
      return bytes
        ? route.fulfill({ status: 200, contentType: 'application/java-archive', body: Buffer.from(bytes) })
        : cfJson(route, { error: 'not_found' }, 404);
    }
    if (request.method() !== 'POST') return cfJson(route, { error: 'not_found' }, 404);
    const body = request.postDataJSON() as { fingerprints?: number[]; modIds?: number[]; fileIds?: number[] };
    if (path === '/api/cf/fingerprints') {
      if (opts.failFingerprints) return cfJson(route, { error: 'upstream_unavailable' }, 502);
      const exactMatches = (body.fingerprints ?? []).flatMap((fp) => {
        const file = cf.fileByFingerprint.get(fp);
        return file ? [{ id: file.modId, file, latestFiles: [] }] : [];
      });
      return cfJson(route, { data: { isCacheBuilt: true, exactMatches, unmatchedFingerprints: [] } });
    }
    if (path === '/api/cf/mods') return cfJson(route, { data: (body.modIds ?? []).flatMap((id) => cf.mods.get(id) ?? []) });
    if (path === '/api/cf/files') return cfJson(route, { data: (body.fileIds ?? []).flatMap((id) => cf.files.get(id) ?? []) });
    return cfJson(route, { error: 'not_found' }, 404);
  });
}
