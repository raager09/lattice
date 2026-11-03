import { describe, expect, it, vi } from 'vitest';
import { resolve, type Lookup } from '../sources/resolve.ts';
import type { BuildRef, Identified, JarId, ModSource, ScannedJar, SourceId, Target } from '../sources/types.ts';
import { identifyAll, lookupAll, type Identification } from './pipeline.ts';

function jar(id: string): ScannedJar {
  return { id, fileName: id, size: 1, sha1: `sha-${id}`, cfFingerprint: 1, meta: null, disabled: false };
}
function build(source: SourceId, id: string, published: string): BuildRef {
  return {
    source, id, versionNumber: id, fileName: `${id}.jar`, downloadUrl: 'https://cdn.modrinth.com/x', size: 1,
    hash: { algo: 'sha512', value: 'a' }, gameVersions: ['1.21.1'], releaseType: 'release',
    published, changelogUrl: '', requires: [],
  };
}
function ident(source: SourceId, projectId: string): Identified {
  return {
    project: { source, id: projectId, slug: projectId, title: projectId, iconUrl: null, pageUrl: '' },
    current: build(source, `${projectId}-old`, '2024-01-01T00:00:00Z'),
  };
}

function fakeSource(
  id: SourceId,
  identify: ModSource['identify'],
  latest: ModSource['latest'] = async () => new Map(),
): ModSource {
  return { id, identify: vi.fn(identify), latest: vi.fn(latest) };
}

function deferred<T>() {
  let resolveFn!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolveFn = r; });
  return { promise, resolve: resolveFn };
}

const jars = [jar('a.jar'), jar('b.jar'), jar('c.jar')];
const target: Target = { minecraft: '1.21.4', loader: 'fabric', channel: 'release' };
const lookup: Lookup = { target, migrating: false };

describe('identifyAll', () => {
  it('runs Modrinth and CurseForge in parallel', async () => {
    const mrDone = deferred<Map<JarId, Identified>>();
    const cfDone = deferred<Map<JarId, Identified>>();
    const modrinth = fakeSource('modrinth', () => mrDone.promise);
    const curseforge = fakeSource('curseforge', () => cfDone.promise);

    const pending = identifyAll(jars, { modrinth, curseforge });
    expect(modrinth.identify).toHaveBeenCalledWith(jars);
    expect(curseforge.identify).toHaveBeenCalledWith(jars);

    const mr = new Map([['a.jar', ident('modrinth', 'pa')]]);
    const cf = new Map([['b.jar', ident('curseforge', 'pb')]]);
    cfDone.resolve(cf);
    mrDone.resolve(mr);
    expect(await pending).toEqual({ mr, cf, cfFailed: false });
  });

  it('keeps Modrinth results when CurseForge throws', async () => {
    const mr = new Map([['a.jar', ident('modrinth', 'pa')]]);
    const ids = await identifyAll(jars, {
      modrinth: fakeSource('modrinth', async () => mr),
      curseforge: fakeSource('curseforge', async () => { throw new Error('cf down'); }),
    });
    expect(ids).toEqual({ mr, cf: null, cfFailed: true });
  });

  it('without a CurseForge source gives cf null and cfFailed false', async () => {
    const mr = new Map([['a.jar', ident('modrinth', 'pa')]]);
    const ids = await identifyAll(jars, { modrinth: fakeSource('modrinth', async () => mr), curseforge: null });
    expect(ids).toEqual({ mr, cf: null, cfFailed: false });
  });

  it('rejects when Modrinth throws', async () => {
    const modrinth = fakeSource('modrinth', async () => { throw new Error('mr down'); });
    await expect(identifyAll(jars, { modrinth, curseforge: null })).rejects.toThrow('mr down');
  });
});

describe('lookupAll', () => {
  const mrIds = new Map([['a.jar', ident('modrinth', 'pa')]]);
  const cfIds = new Map([['b.jar', ident('curseforge', 'pb')]]);
  const mrLatest = new Map<JarId, BuildRef | null>([['a.jar', build('modrinth', 'pa-new', '2025-01-01T00:00:00Z')]]);
  const cfLatest = new Map<JarId, BuildRef | null>([['b.jar', build('curseforge', 'pb-new', '2025-01-01T00:00:00Z')]]);

  it('passes the target to both latest calls and returns the resolved mods', async () => {
    const modrinth = fakeSource('modrinth', async () => mrIds, async () => mrLatest);
    const curseforge = fakeSource('curseforge', async () => cfIds, async () => cfLatest);
    const ids: Identification = { mr: mrIds, cf: cfIds, cfFailed: false };

    const out = await lookupAll(jars, ids, lookup, { modrinth, curseforge });
    expect(modrinth.latest).toHaveBeenCalledWith(mrIds, target);
    expect(curseforge.latest).toHaveBeenCalledWith(cfIds, target);
    expect(out.cfFailed).toBe(false);
    expect(out.mods).toEqual(
      resolve(jars, { identified: mrIds, latest: mrLatest }, { identified: cfIds, latest: cfLatest }, lookup),
    );
    expect(out.mods.map((m) => m.status)).toEqual(['update', 'update', 'unknown']);
  });

  it('falls back to Modrinth-only results when CurseForge latest throws', async () => {
    const modrinth = fakeSource('modrinth', async () => mrIds, async () => mrLatest);
    const curseforge = fakeSource('curseforge', async () => cfIds, async () => { throw new Error('cf down'); });

    const out = await lookupAll(jars, { mr: mrIds, cf: cfIds, cfFailed: false }, lookup, { modrinth, curseforge });
    expect(out.cfFailed).toBe(true);
    expect(out.mods).toEqual(resolve(jars, { identified: mrIds, latest: mrLatest }, null, lookup));
  });

  it('skips CurseForge when identification already failed, and still reports cfFailed', async () => {
    const modrinth = fakeSource('modrinth', async () => mrIds, async () => mrLatest);
    const curseforge = fakeSource('curseforge', async () => cfIds, async () => cfLatest);

    const out = await lookupAll(jars, { mr: mrIds, cf: null, cfFailed: true }, lookup, { modrinth, curseforge });
    expect(curseforge.latest).not.toHaveBeenCalled();
    expect(out.cfFailed).toBe(true);
    expect(out.mods).toEqual(resolve(jars, { identified: mrIds, latest: mrLatest }, null, lookup));
  });

  it('resolves with the migration flag: an older build for the target is an update', async () => {
    const olderForTarget = new Map<JarId, BuildRef | null>([['a.jar', build('modrinth', 'pa-1214', '2023-01-01T00:00:00Z')]]);
    const modrinth = fakeSource('modrinth', async () => mrIds, async () => olderForTarget);
    const ids: Identification = { mr: mrIds, cf: null, cfFailed: false };
    const services = { modrinth, curseforge: null };

    expect((await lookupAll(jars, ids, lookup, services)).mods[0].status).toBe('current');
    expect((await lookupAll(jars, ids, { target, migrating: true }, services)).mods[0].status).toBe('update');
  });

  it('rejects when Modrinth latest throws', async () => {
    const modrinth = fakeSource('modrinth', async () => mrIds, async () => { throw new Error('mr down'); });
    await expect(lookupAll(jars, { mr: mrIds, cf: null, cfFailed: false }, lookup, { modrinth, curseforge: null }))
      .rejects.toThrow('mr down');
  });
});
