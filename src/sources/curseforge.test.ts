import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../tests/support/msw.ts';
import { CF_LOADER, createCurseForgeSource, fetchCfStatus } from './curseforge.ts';
import type { ScannedJar, Target } from './types.ts';
import fingerprintsFx from '../../tests/fixtures/api/curseforge/fingerprints.json';
import modsFx from '../../tests/fixtures/api/curseforge/mods.json';
import filesFx from '../../tests/fixtures/api/curseforge/files.json';

/* eslint-disable @typescript-eslint/no-explicit-any */
const MATCHES = fingerprintsFx.data.exactMatches as any[];
const MODS = modsFx.data as any[];
const FILES = filesFx.data as any[];
const modById = (id: number) => MODS.find((m) => m.id === id);
const fileById = (id: number) => FILES.find((f) => f.id === id);
const sha1Of = (f: any) => f.hashes.find((h: any) => h.algo === 1).value.toLowerCase();

const ORIGIN = 'http://localhost';
const BASE = `${ORIGIN}/api/cf`;
const jar = (id: string, cfFingerprint: number, sha1 = 'abc'): ScannedJar =>
  ({ id, fileName: id, size: 1, sha1, cfFingerprint, meta: null, disabled: false });
/** A jar whose fingerprint is that of fixture file `fileId`; its id is the file's name. */
const jarOfFile = (fileId: number): ScannedJar => {
  const f = fileById(fileId);
  return jar(f.fileName, f.fileFingerprint);
};
const jarId = (fileId: number) => fileById(fileId).fileName as string;
const jars = MATCHES.map((m) => jar(m.file.fileName, m.file.fileFingerprint));

interface Calls { fingerprints: any[]; mods: any[]; files: any[] }
function serve(): Calls {
  const calls: Calls = { fingerprints: [], mods: [], files: [] };
  server.use(
    http.post(`${BASE}/fingerprints`, async ({ request }) => {
      const body: any = await request.json();
      calls.fingerprints.push(body);
      const exactMatches = MATCHES.filter((m) => body.fingerprints.includes(m.file.fileFingerprint));
      return HttpResponse.json({ data: { ...fingerprintsFx.data, exactMatches } });
    }),
    http.post(`${BASE}/mods`, async ({ request }) => {
      const body: any = await request.json();
      calls.mods.push(body);
      return HttpResponse.json({ data: MODS.filter((m) => body.modIds.includes(m.id)) });
    }),
    http.post(`${BASE}/files`, async ({ request }) => {
      const body: any = await request.json();
      calls.files.push(body);
      return HttpResponse.json({ data: FILES.filter((f) => body.fileIds.includes(f.id)) });
    }),
  );
  return calls;
}

const source = () => createCurseForgeSource({ base: BASE });
const target = (loader: Target['loader'], channel: Target['channel'] = 'release', minecraft = '1.21.4'): Target =>
  ({ minecraft, loader, channel });

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('CF_LOADER', () => {
  it('maps loaders to CurseForge ids', () => {
    expect(CF_LOADER).toEqual({ forge: 1, fabric: 4, quilt: 5, neoforge: 6 });
  });
});

describe('identify', () => {
  it('maps each jar by fingerprint to its project and current build', async () => {
    const calls = serve();
    const ids = await source().identify(jars);
    expect(ids.size).toBe(MATCHES.length);
    expect(calls.fingerprints).toHaveLength(1);
    expect(calls.mods).toHaveLength(1);
    expect(Object.keys(calls.fingerprints[0])).toEqual(['fingerprints']);
    expect(Object.keys(calls.mods[0])).toEqual(['modIds']);
    for (const m of MATCHES) {
      const mod = modById(m.id);
      const f = m.file;
      const got = ids.get(f.fileName)!;
      expect(got.project).toEqual({
        source: 'curseforge', id: String(mod.id), slug: mod.slug, title: mod.name,
        iconUrl: mod.logo?.thumbnailUrl ?? null, pageUrl: mod.links.websiteUrl,
      });
      expect(got.current).toMatchObject({
        source: 'curseforge', id: String(f.id), versionNumber: f.displayName, fileName: f.fileName,
        size: f.fileLength, hash: { algo: 'sha1', value: sha1Of(f) }, gameVersions: f.gameVersions,
        published: f.fileDate, changelogUrl: `${mod.links.websiteUrl}/files/${f.id}`, requires: [],
      });
    }
  });

  it('maps release types 1/2/3 to release/beta/alpha', async () => {
    serve();
    server.use(http.post(`${BASE}/fingerprints`, () => HttpResponse.json({
      data: {
        exactMatches: [1, 2, 3].map((rt) => ({
          id: 1002, file: { ...fileById(6001), id: 600 + rt, releaseType: rt, fileFingerprint: rt },
        })),
      },
    })));
    const out = await source().identify([jar('a', 1), jar('b', 2), jar('c', 3)]);
    expect([...out.values()].map((v) => v.current.releaseType)).toEqual(['release', 'beta', 'alpha']);
  });

  it('skips jars without a fingerprint or sha1 and sends no request when none are left', async () => {
    const calls = serve();
    const out = await source().identify([jar('zero.jar', 0), jar('nohash.jar', 123, '')]);
    expect(out.size).toBe(0);
    expect(calls.fingerprints).toHaveLength(0);
    expect(calls.mods).toHaveLength(0);
  });

  it('identifies every jar that shares a fingerprint', async () => {
    const calls = serve();
    const fp = MATCHES[0].file.fileFingerprint;
    const out = await source().identify([jar('one.jar', fp), jar('two.jar', fp)]);
    expect([...out.keys()]).toEqual(['one.jar', 'two.jar']);
    expect(calls.fingerprints[0].fingerprints).toEqual([fp]);
  });

  it('gives a download URL only when upstream has one and the mod allows distribution', async () => {
    serve();
    const ids = await source().identify(jars);
    expect(ids.get(jarId(5001))!.current.downloadUrl).toBe('/api/cf/download?fileId=5001');
    expect(ids.get(jarId(7001))!.current.downloadUrl).toBeNull(); // mod disallows distribution
  });
});

describe('latest', () => {
  async function run(t: Target, js: ScannedJar[] = jars) {
    const calls = serve();
    const src = source();
    const ids = await src.identify(js);
    return { calls, ids, out: await src.latest(ids, t) };
  }

  it('picks the highest release file id for the loader and game version', async () => {
    const { out, ids } = await run(target('fabric'));
    expect([...out.keys()].sort()).toEqual([...ids.keys()].sort());
    expect(out.get(jarId(5001))!.id).toBe('5002');
  });

  it('accepts quilt or fabric files for quilt', async () => {
    const { out } = await run(target('quilt'));
    expect(out.get(jarId(5001))!.id).toBe('5006');
  });

  it('accepts release, beta and alpha for channel all', async () => {
    const { out } = await run(target('fabric', 'all'));
    expect(out.get(jarId(5001))!.id).toBe('5003');
  });

  it('gives null when nothing matches', async () => {
    const { out } = await run(target('forge', 'release', '1.20.1'));
    expect([...out.values()].every((v) => v === null)).toBe(true);
  });

  it('fetches all chosen files in one request and skips the already installed one', async () => {
    const { calls, ids, out } = await run(target('fabric'));
    expect(calls.files).toHaveLength(1);
    expect(Object.keys(calls.files[0])).toEqual(['fileIds']);
    expect([...calls.files[0].fileIds].sort()).toEqual([5002, 7002, 8002]);
    expect(out.get(jarId(6001))).toEqual(ids.get(jarId(6001))!.current);
    expect(out.get(jarId(9001))).toBeNull();
  });

  it('makes no files request when every chosen file is already installed', async () => {
    const { calls } = await run(target('fabric'), [jarOfFile(6001)]);
    expect(calls.files).toHaveLength(0);
  });

  it('maps the latest build', async () => {
    const { out } = await run(target('fabric'));
    const f = fileById(5002);
    expect(out.get(jarId(5001))).toEqual({
      source: 'curseforge', id: '5002', versionNumber: f.displayName, fileName: f.fileName,
      downloadUrl: '/api/cf/download?fileId=5002', size: f.fileLength, hash: { algo: 'sha1', value: sha1Of(f) },
      gameVersions: f.gameVersions, releaseType: 'release', published: f.fileDate,
      changelogUrl: `${modById(1001).links.websiteUrl}/files/5002`, requires: [],
    });
  });

  it('nulls downloadUrl when distribution is disallowed or upstream has no URL', async () => {
    const { out } = await run(target('fabric'));
    expect(out.get(jarId(7001))!.downloadUrl).toBeNull(); // allowModDistribution false
    expect(out.get(jarId(8001))!.downloadUrl).toBeNull(); // upstream downloadUrl null
  });

  it('treats a chosen file without a sha1 as no compatible build', async () => {
    serve();
    server.use(http.post(`${BASE}/files`, () => HttpResponse.json({
      data: [{ ...fileById(5002), hashes: [{ value: 'f'.repeat(32), algo: 2 }] }],
    })));
    const src = source();
    const ids = await src.identify([jarOfFile(5001)]);
    expect((await src.latest(ids, target('fabric'))).get(jarId(5001))).toBeNull();
  });
});

describe('fetchCfStatus', () => {
  const status = (res: () => Response) => fetchCfStatus(async () => res());
  it('is true only for { enabled: true }', async () => {
    expect(await status(() => Response.json({ enabled: true }))).toBe(true);
    expect(await status(() => Response.json({ enabled: false }))).toBe(false);
  });
  it('is false when the request never resolves, within the timeout', async () => {
    const start = Date.now();
    expect(await fetchCfStatus(() => new Promise<Response>(() => {}), 50)).toBe(false);
    expect(Date.now() - start).toBeLessThan(1000);
  });
  it('is false for a 404, a network error or a malformed body', async () => {
    expect(await status(() => new Response('{}', { status: 404 }))).toBe(false);
    expect(await fetchCfStatus(async () => { throw new TypeError('network'); })).toBe(false);
    expect(await status(() => new Response('nope'))).toBe(false);
  });
});

describe('chunking', () => {
  const synthMod = (id: number) => ({
    id, name: `m${id}`, slug: `m${id}`, links: { websiteUrl: `https://x/${id}` }, logo: null,
    allowModDistribution: true, latestFilesIndexes: [{ gameVersion: '1.21.4', fileId: id + 100_000, releaseType: 1, modLoader: 4 }],
  });
  const synthFile = (id: number, modId: number) => ({ ...fileById(6001), id, modId, fileFingerprint: id });
  const N = 1001;

  it('splits fingerprints, modIds and fileIds into requests of at most 1000 and merges the results', async () => {
    const calls = { fingerprints: [] as number[][], mods: [] as number[][], files: [] as number[][] };
    server.use(
      http.post(`${BASE}/fingerprints`, async ({ request }) => {
        const { fingerprints } = (await request.json()) as { fingerprints: number[] };
        calls.fingerprints.push(fingerprints);
        return HttpResponse.json({ data: { exactMatches: fingerprints.map((fp) => ({ id: fp, file: synthFile(fp, fp) })) } });
      }),
      http.post(`${BASE}/mods`, async ({ request }) => {
        const { modIds } = (await request.json()) as { modIds: number[] };
        calls.mods.push(modIds);
        return HttpResponse.json({ data: modIds.map(synthMod) });
      }),
      http.post(`${BASE}/files`, async ({ request }) => {
        const { fileIds } = (await request.json()) as { fileIds: number[] };
        calls.files.push(fileIds);
        return HttpResponse.json({ data: fileIds.map((id) => synthFile(id, id - 100_000)) });
      }),
    );
    const src = source();
    const ids = await src.identify(Array.from({ length: N }, (_, i) => jar(`j${i}`, i + 1)));
    expect(ids.size).toBe(N);
    expect(calls.fingerprints.map((c) => c.length).sort()).toEqual([1, 1000]);
    expect(calls.mods.map((c) => c.length).sort()).toEqual([1, 1000]);

    const out = await src.latest(ids, target('fabric'));
    expect(calls.files.map((c) => c.length).sort()).toEqual([1, 1000]);
    expect([...out.values()].every((b) => b !== null)).toBe(true);
  });
});
