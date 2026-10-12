import { describe, expect, it } from 'vitest';
import { isNewer, resolve, type SourceData } from './resolve';
import type { BuildRef, Dependency, Identified, JarId, ScannedJar, SourceId } from './types';

function jar(id: string, modId?: string): ScannedJar {
  return {
    id, fileName: id, size: 1, sha1: id, cfFingerprint: 0,
    meta: modId ? { modId, displayName: modId, version: '1', loader: 'fabric', mcRange: null } : null,
  };
}
function build(source: SourceId, id: string, published: string, extra: Partial<BuildRef> = {}): BuildRef {
  return {
    source, id, versionNumber: id, fileName: `${id}.jar`, downloadUrl: 'https://x', size: 1,
    hash: { algo: 'sha1', value: 'a' }, gameVersions: ['1.21'], releaseType: 'release',
    published, changelogUrl: '', requires: [], ...extra,
  };
}
function ident(source: SourceId, projectId: string, current: BuildRef): Identified {
  return { project: { source, id: projectId, slug: projectId, title: projectId, iconUrl: null, pageUrl: '' }, current };
}
function data(
  identified: [string, Identified][] = [],
  latest: [string, BuildRef | null][] = [],
): SourceData {
  return { identified: new Map<JarId, Identified>(identified), latest: new Map<JarId, BuildRef | null>(latest) };
}
const empty = data();
const old = (s: SourceId) => build(s, 'old', '2024-01-01T00:00:00Z');
const newer = (s: SourceId) => build(s, 'new', '2025-01-01T00:00:00Z');

describe('isNewer', () => {
  it('requires a different id and a later date', () => {
    expect(isNewer(newer('modrinth'), old('modrinth'))).toBe(true);
    expect(isNewer(old('modrinth'), old('modrinth'))).toBe(false);
    expect(isNewer(build('modrinth', 'x', '2023-01-01T00:00:00Z'), old('modrinth'))).toBe(false);
  });
  it('is false for unparseable dates', () => {
    expect(isNewer(build('modrinth', 'x', 'garbage'), old('modrinth'))).toBe(false);
    expect(isNewer(newer('modrinth'), build('modrinth', 'y', 'garbage'))).toBe(false);
  });
});

describe('resolve status', () => {
  const j = jar('a.jar');
  it('modrinth newer -> update', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', newer('modrinth')]]);
    const [r] = resolve([j], mr, null);
    expect(r.status).toBe('update');
    expect(r.source).toBe('modrinth');
    expect(r.latest?.id).toBe('new');
    expect(r.current?.id).toBe('old');
    expect(r.project?.id).toBe('A');
  });
  it('modrinth same id -> current', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', old('modrinth')]]);
    const [r] = resolve([j], mr, null);
    expect(r.status).toBe('current');
    expect(r.source).toBe('modrinth');
    expect(r.latest?.id).toBe('old');
  });
  it('MR latest null, CF newer -> update from curseforge', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', null]]);
    const cf = data([['a.jar', ident('curseforge', '9', old('curseforge'))]], [['a.jar', newer('curseforge')]]);
    const [r] = resolve([j], mr, cf);
    expect(r.status).toBe('update');
    expect(r.source).toBe('curseforge');
    expect(r.project?.source).toBe('curseforge');
    expect(r.missingDeps).toEqual([]);
  });
  it('MR unidentified, CF newer -> update; CF same -> current', () => {
    const cfU = data([['a.jar', ident('curseforge', '9', old('curseforge'))]], [['a.jar', newer('curseforge')]]);
    expect(resolve([j], empty, cfU)[0]).toMatchObject({ status: 'update', source: 'curseforge' });
    const cfC = data([['a.jar', ident('curseforge', '9', old('curseforge'))]], [['a.jar', old('curseforge')]]);
    expect(resolve([j], empty, cfC)[0]).toMatchObject({ status: 'current', source: 'curseforge' });
  });
  it('identified but both latests null -> not_ported, MR preferred', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', null]]);
    const cf = data([['a.jar', ident('curseforge', '9', old('curseforge'))]], [['a.jar', null]]);
    const [r] = resolve([j], mr, cf);
    expect(r).toMatchObject({ status: 'not_ported', source: 'modrinth', latest: null, prerelease: false });
    const [r2] = resolve([j], empty, cf);
    expect(r2).toMatchObject({ status: 'not_ported', source: 'curseforge', latest: null });
  });
  it('neither identified -> unknown', () => {
    const [r] = resolve([j], empty, null);
    expect(r).toMatchObject({ status: 'unknown', source: null, project: null, current: null, latest: null });
  });
  it('older published with different id -> current (MR and CF)', () => {
    const older = build('modrinth', 'older', '2020-01-01T00:00:00Z');
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', older]]);
    expect(resolve([j], mr, null)[0]).toMatchObject({ status: 'current', source: 'modrinth' });
    const olderCf = build('curseforge', 'older', '2020-01-01T00:00:00Z');
    const cf = data([['a.jar', ident('curseforge', '9', old('curseforge'))]], [['a.jar', olderCf]]);
    expect(resolve([j], empty, cf)[0]).toMatchObject({ status: 'current', source: 'curseforge' });
  });
  it('prerelease flag', () => {
    const beta = build('modrinth', 'new', '2025-01-01T00:00:00Z', { releaseType: 'beta' });
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', beta]]);
    expect(resolve([j], mr, null)[0].prerelease).toBe(true);
    const mr2 = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', newer('modrinth')]]);
    expect(resolve([j], mr2, null)[0].prerelease).toBe(false);
  });
  it('keeps input order', () => {
    const out = resolve([jar('z.jar'), jar('a.jar')], empty, null);
    expect(out.map((r) => r.jar.id)).toEqual(['z.jar', 'a.jar']);
  });
});

describe('resolve duplicates', () => {
  it('flags jars sharing a project', () => {
    const mr = data(
      [['a.jar', ident('modrinth', 'A', old('modrinth'))], ['b.jar', ident('modrinth', 'A', old('modrinth'))], ['c.jar', ident('modrinth', 'C', old('modrinth'))]],
      [['a.jar', null], ['b.jar', null], ['c.jar', null]],
    );
    const out = resolve([jar('a.jar'), jar('b.jar'), jar('c.jar')], mr, null);
    expect(out[0]).toMatchObject({ duplicate: true, duplicateKey: 'modrinth:A' });
    expect(out[1]).toMatchObject({ duplicate: true, duplicateKey: 'modrinth:A' });
    expect(out[2]).toMatchObject({ duplicate: false, duplicateKey: null });
  });
  it('flags unidentified jars sharing meta.modId', () => {
    const out = resolve([jar('a.jar', 'foo'), jar('b.jar', 'foo'), jar('c.jar', 'bar'), jar('d.jar')], empty, null);
    expect(out[0]).toMatchObject({ duplicate: true, duplicateKey: 'meta:foo' });
    expect(out[1]).toMatchObject({ duplicate: true, duplicateKey: 'meta:foo' });
    expect(out[2]).toMatchObject({ duplicate: false, duplicateKey: null });
    expect(out[3]).toMatchObject({ duplicate: false, duplicateKey: null });
  });
});

describe('resolve missingDeps', () => {
  const fabricApi: Dependency = { projectId: 'P7WACHOE', title: 'Fabric API' };
  const upd = build('modrinth', 'new', '2025-01-01T00:00:00Z', { requires: [fabricApi] });
  it('lists required deps absent from the folder', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', upd]]);
    expect(resolve([jar('a.jar')], mr, null)[0].missingDeps).toEqual([fabricApi]);
  });
  it('is empty when the dep is installed', () => {
    const mr = data(
      [['a.jar', ident('modrinth', 'A', old('modrinth'))], ['f.jar', ident('modrinth', 'P7WACHOE', old('modrinth'))]],
      [['a.jar', upd], ['f.jar', null]],
    );
    const out = resolve([jar('a.jar'), jar('f.jar')], mr, null);
    expect(out[0].missingDeps).toEqual([]);
  });
  it('is empty for non-update rows', () => {
    const cur = build('modrinth', 'old', '2024-01-01T00:00:00Z', { requires: [fabricApi] });
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', cur]]);
    expect(resolve([jar('a.jar')], mr, null)[0].missingDeps).toEqual([]);
  });
});
