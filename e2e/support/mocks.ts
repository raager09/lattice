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
