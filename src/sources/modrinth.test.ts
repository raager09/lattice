import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../tests/support/msw.ts';
import { createModrinthSource, fetchGameVersions, MODRINTH_API } from './modrinth.ts';
import type { Identified, ScannedJar } from './types.ts';
import hashes from '../../tests/fixtures/api/modrinth/hashes.json';
import versionFiles from '../../tests/fixtures/api/modrinth/version_files.json';
import projectsFx from '../../tests/fixtures/api/modrinth/projects.json';
import updateFx from '../../tests/fixtures/api/modrinth/update_1.21.4_release.json';
import depsFx from '../../tests/fixtures/api/modrinth/deps_projects.json';
import gameVersionsFx from '../../tests/fixtures/api/modrinth/game_versions.json';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Dict<T> = Record<string, T>;
const VF = versionFiles as Dict<any>;
const UPD = updateFx as Dict<any>;
const PROJECTS = projectsFx as any[];
const DEPS = depsFx as any[];
const slugs = Object.keys(hashes) as (keyof typeof hashes)[];

const jar = (id: string, sha1: string): ScannedJar =>
  ({ id, fileName: id, size: 1, sha1, cfFingerprint: 0, meta: null, disabled: false });
const jars = slugs.map((s) => jar(`${s}.jar`, hashes[s]));

const primary = (v: any) => v.files.find((f: any) => f.primary) ?? v.files[0];
const projectsById = (list: any[]) => new Map(list.map((p) => [p.id, p]));

interface Calls { identifyBodies: any[]; updateBodies: any[]; projectGets: string[] }
function serve(): Calls {
  const calls: Calls = { identifyBodies: [], updateBodies: [], projectGets: [] };
  const all = projectsById([...PROJECTS, ...DEPS]);
  const pick = (map: Dict<any>, hs: string[]) =>
    Object.fromEntries(hs.filter((h) => map[h]).map((h) => [h, map[h]]));
  server.use(
    http.post(`${MODRINTH_API}/version_files`, async ({ request }) => {
      const body: any = await request.json();
      calls.identifyBodies.push(body);
      return HttpResponse.json(pick(VF, body.hashes));
    }),
    http.post(`${MODRINTH_API}/version_files/update`, async ({ request }) => {
      const body: any = await request.json();
      calls.updateBodies.push(body);
      return HttpResponse.json(pick(UPD, body.hashes));
    }),
    http.get(`${MODRINTH_API}/projects`, ({ request }) => {
      const ids: string[] = JSON.parse(new URL(request.url).searchParams.get('ids')!);
      calls.projectGets.push(...ids);
      return HttpResponse.json(ids.map((id) => all.get(id)).filter(Boolean));
    }),
  );
  return calls;
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('identify', () => {
  it('identifies all fixture jars with project and current build', async () => {
    const calls = serve();
    const out = await createModrinthSource().identify(jars);
    expect(out.size).toBe(5);
    expect(calls.identifyBodies[0].algorithm).toBe('sha1');
    const byId = projectsById(PROJECTS);
    for (const slug of slugs) {
      const v = VF[hashes[slug]];
      const p = byId.get(v.project_id);
      const got = out.get(`${slug}.jar`)!;
      const f = primary(v);
      expect(got.project.slug).toBe(slug);
      expect(got.project.title).toBe(p.title);
      expect(got.project.iconUrl).toBe(p.icon_url);
      expect(got.project.pageUrl).toBe(`https://modrinth.com/mod/${slug}`);
      expect(got.current.id).toBe(v.id);
      expect(got.current.hash).toEqual({ algo: 'sha512', value: f.hashes.sha512 });
      expect(got.current.fileName).toBe(f.filename);
      expect(got.current.downloadUrl).toBe(f.url);
      expect(got.current.size).toBe(f.size);
      expect(got.current.versionNumber).toBe(v.version_number);
      expect(got.current.published).toBe(v.date_published);
      expect(got.current.releaseType).toBe(v.version_type);
      expect(got.current.requires).toEqual([]);
      expect(got.current.changelogUrl).toBe(`https://modrinth.com/mod/${slug}/version/${v.id}`);
    }
  });

  it('omits unknown hashes and never sends an empty sha1', async () => {
    const calls = serve();
    const out = await createModrinthSource().identify([
      jars[0], jar('mystery.jar', 'f'.repeat(40)), jar('nohash.jar', ''),
    ]);
    expect([...out.keys()]).toEqual([jars[0].id]);
    expect(calls.identifyBodies[0].hashes).toEqual([hashes[slugs[0]], 'f'.repeat(40)]);
  });

  it('identifies two jars that share a sha1', async () => {
    serve();
    const out = await createModrinthSource().identify([jar('a.jar', hashes.sodium), jar('b.jar', hashes.sodium)]);
    expect([...out.keys()].sort()).toEqual(['a.jar', 'b.jar']);
  });

  it('makes no requests for empty input', async () => {
    const calls = serve();
    expect((await createModrinthSource().identify([jar('x.jar', '')])).size).toBe(0);
    expect((await createModrinthSource().identify([])).size).toBe(0);
    expect(calls.identifyBodies).toHaveLength(0);
  });

  it('chunks project lookups at 100 ids', async () => {
    const gets: number[] = [];
    server.use(
      http.post(`${MODRINTH_API}/version_files`, async ({ request }) => {
        const body: any = await request.json();
        return HttpResponse.json(Object.fromEntries(body.hashes.map((h: string, i: number) => [h, {
          id: `v${i}`, project_id: `p${i}`, version_number: '1', version_type: 'release',
          date_published: '2024-01-01T00:00:00Z', game_versions: [], dependencies: [],
          files: [{ hashes: { sha512: 'aa' }, url: 'u', filename: 'f.jar', primary: true, size: 1 }],
        }])));
      }),
      http.get(`${MODRINTH_API}/projects`, ({ request }) => {
        const ids: string[] = JSON.parse(new URL(request.url).searchParams.get('ids')!);
        gets.push(ids.length);
        return HttpResponse.json(ids.map((id) => ({ id, slug: id, title: id, icon_url: null })));
      }),
    );
    const many = Array.from({ length: 250 }, (_, i) => jar(`m${i}.jar`, i.toString(16).padStart(40, '0')));
    const out = await createModrinthSource().identify(many);
    expect(out.size).toBe(250);
    expect(gets.sort((a, b) => a - b)).toEqual([50, 100, 100]);
  });
});

describe('latest', () => {
  const target = { minecraft: '1.21.4', loader: 'fabric' as const, channel: 'release' as const };

  async function setup() {
    const calls = serve();
    const src = createModrinthSource();
    const identified = await src.identify(jars);
    calls.projectGets.length = 0;
    return { calls, src, identified };
  }

  it('sends the target and maps results back to jars', async () => {
    const { calls, src, identified } = await setup();
    const out = await src.latest(identified, target);
    expect(calls.updateBodies[0]).toMatchObject({
      algorithm: 'sha1', loaders: ['fabric'], game_versions: ['1.21.4'], version_types: ['release'],
    });
    const depProjects = new Map(DEPS.map((p) => [p.id, p]));
    expect(out.size).toBe(5);
    for (const slug of slugs) {
      const v = UPD[hashes[slug]];
      const got = out.get(`${slug}.jar`);
      if (!v) { expect(got).toBeNull(); continue; }
      expect(got!.id).toBe(v.id);
      expect(got!.hash.value).toBe(primary(v).hashes.sha512);
      expect(got!.versionNumber).toBe(v.version_number);
      expect(got!.gameVersions).toEqual(v.game_versions);
      expect(got!.changelogUrl).toBe(`https://modrinth.com/mod/${slug}/version/${v.id}`);
      const required = v.dependencies.filter((d: any) => d.dependency_type === 'required' && d.project_id);
      expect(got!.requires).toEqual(
        required.map((d: any) => ({
          projectId: d.project_id, slug: depProjects.get(d.project_id).slug, title: depProjects.get(d.project_id).title,
        })));
    }
    expect([...out.values()].some((b) => b && b.requires.length > 0)).toBe(true);
  });

  it('only looks up dependency projects that are not already identified', async () => {
    const { calls, src, identified } = await setup();
    await src.latest(identified, target);
    const known = new Set([...identified.values()].map((i) => i.project.id));
    expect(calls.projectGets.length).toBeGreaterThan(0);
    for (const id of calls.projectGets) expect(known.has(id)).toBe(false);
  });

  it('maps a hash omitted from the update response to null', async () => {
    const { src, identified } = await setup();
    server.use(http.post(`${MODRINTH_API}/version_files/update`, () => HttpResponse.json({})));
    const out = await src.latest(identified, target);
    expect([...out.values()]).toEqual([null, null, null, null, null]);
  });

  it('sends all three version types for channel all', async () => {
    const { calls, src, identified } = await setup();
    await src.latest(identified, { ...target, channel: 'all' });
    expect(calls.updateBodies[0].version_types).toEqual(['release', 'beta', 'alpha']);
  });

  it('falls back to fabric for quilt', async () => {
    const { calls, src, identified } = await setup();
    await src.latest(identified, { ...target, loader: 'quilt' });
    expect(calls.updateBodies[0].loaders).toEqual(['quilt', 'fabric']);
  });

  it('makes no requests for empty input', async () => {
    const calls = serve();
    expect((await createModrinthSource().latest(new Map<string, Identified>(), target)).size).toBe(0);
    expect(calls.updateBodies).toHaveLength(0);
  });
});

describe('fetchGameVersions', () => {
  it('maps version_type to type, preserving order', async () => {
    server.use(http.get(`${MODRINTH_API}/tag/game_version`, () => HttpResponse.json(gameVersionsFx)));
    const out = await fetchGameVersions();
    const raw = gameVersionsFx as any[];
    expect(out).toHaveLength(raw.length);
    expect(out.map((v) => v.version)).toEqual(raw.map((v) => v.version));
    expect(out[0]).toEqual({ version: raw[0].version, type: raw[0].version_type, date: raw[0].date, major: raw[0].major });
  });
});
