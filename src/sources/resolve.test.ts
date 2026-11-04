import { describe, expect, it } from 'vitest';
import { isNewer, resolve as resolveWith, type Lookup, type SourceData } from './resolve';
import type { BuildRef, Dependency, Identified, JarId, ScannedJar, SourceId } from './types';

const SAME_VERSION: Lookup = { target: { minecraft: '1.21', loader: 'fabric', channel: 'release' }, migrating: false };
const resolve = (jars: ScannedJar[], mr: SourceData, cf: SourceData | null) => resolveWith(jars, mr, cf, SAME_VERSION);

function jar(id: string, modId?: string): ScannedJar {
  return {
    id, fileName: id, size: 1, sha1: id, cfFingerprint: 0, disabled: id.endsWith('.jar.disabled'),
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

describe('resolve across both sites', () => {
  const j = jar('a.jar');
  const at = (s: SourceId, id: string, day: string, extra: Partial<BuildRef> = {}) =>
    build(s, id, `2025-01-${day}T00:00:00Z`, extra);
  const both = (mrLatest: BuildRef, cfLatest: BuildRef, lookup: Lookup = SAME_VERSION) =>
    resolveWith(
      [j],
      data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', mrLatest]]),
      data([['a.jar', ident('curseforge', '9', old('curseforge'))]], [['a.jar', cfLatest]]),
      lookup,
    )[0];

  it('a newer CurseForge build wins, with its project and current', () => {
    const r = both(at('modrinth', 'mr', '05'), at('curseforge', 'cf', '10'));
    expect(r).toMatchObject({ status: 'update', source: 'curseforge' });
    expect(r.latest?.id).toBe('cf');
    expect(r.project).toMatchObject({ source: 'curseforge', id: '9' });
    expect(r.current?.source).toBe('curseforge');
  });

  it('a newer Modrinth build wins', () => {
    const r = both(at('modrinth', 'mr', '10'), at('curseforge', 'cf', '05'));
    expect(r).toMatchObject({ status: 'update', source: 'modrinth' });
    expect(r.project?.source).toBe('modrinth');
  });

  it('a tie goes to Modrinth', () => {
    expect(both(at('modrinth', 'mr', '10'), at('curseforge', 'cf', '10')).source).toBe('modrinth');
  });

  it('CurseForge wins when Modrinth only has the current build', () => {
    const r = both(old('modrinth'), at('curseforge', 'cf', '10'));
    expect(r).toMatchObject({ status: 'update', source: 'curseforge' });
  });

  it('Modrinth wins when the later CurseForge build is the current one there', () => {
    // Uploaded to CurseForge later than the Modrinth update, but it is the jar already installed.
    const cfCurrent = build('curseforge', 'old', '2025-02-01T00:00:00Z');
    const r = resolveWith(
      [j],
      data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', at('modrinth', 'mr', '10')]]),
      data([['a.jar', ident('curseforge', '9', cfCurrent)]], [['a.jar', cfCurrent]]),
      SAME_VERSION,
    )[0];
    expect(r).toMatchObject({ status: 'update', source: 'modrinth' });
  });

  it('both current stays Modrinth', () => {
    expect(both(old('modrinth'), old('curseforge'))).toMatchObject({ status: 'current', source: 'modrinth' });
  });

  it('prefers a downloadable Modrinth build over a newer CurseForge one with no download', () => {
    const r = both(at('modrinth', 'mr', '05'), at('curseforge', 'cf', '10', { downloadUrl: null }));
    expect(r).toMatchObject({ status: 'update', source: 'modrinth' });
    expect(r.latest?.downloadUrl).not.toBeNull();
  });

  it('still shows a CurseForge-only update with no download when Modrinth has nothing newer', () => {
    const r = both(old('modrinth'), at('curseforge', 'cf', '10', { downloadUrl: null }));
    expect(r).toMatchObject({ status: 'update', source: 'curseforge' });
    expect(r.latest?.downloadUrl).toBeNull();
  });

  it('during a migration, compares the target builds statusOf accepts', () => {
    const migrating: Lookup = { target: { minecraft: '1.22', loader: 'fabric', channel: 'release' }, migrating: true };
    const forTarget = { gameVersions: ['1.22'] };
    // Both are older than the installed jar; statusOf still counts them as updates during a migration.
    const r = both(
      build('modrinth', 'mr', '2023-01-01T00:00:00Z', forTarget),
      build('curseforge', 'cf', '2023-06-01T00:00:00Z', forTarget),
      migrating,
    );
    expect(r).toMatchObject({ status: 'update', source: 'curseforge' });
    expect(r.latest?.id).toBe('cf');
  });

  it('keeps Modrinth missing deps only when Modrinth wins', () => {
    const dep: Dependency = { projectId: 'FAPI', slug: 'fabric-api', title: 'Fabric API' };
    expect(both(at('modrinth', 'mr', '10', { requires: [dep] }), at('curseforge', 'cf', '05')).missingDeps).toEqual([dep]);
    expect(both(at('modrinth', 'mr', '05', { requires: [dep] }), at('curseforge', 'cf', '10')).missingDeps).toEqual([]);
  });

  it('still pairs duplicates when the copies resolve to different sites', () => {
    const [a, b] = [jar('a.jar'), jar('b.jar')];
    const mr = data(
      [['a.jar', ident('modrinth', 'A', old('modrinth'))], ['b.jar', ident('modrinth', 'A', old('modrinth'))]],
      [['a.jar', at('modrinth', 'mr', '10')], ['b.jar', old('modrinth')]],
    );
    const cf = data(
      [['a.jar', ident('curseforge', '9', old('curseforge'))], ['b.jar', ident('curseforge', '9', old('curseforge'))]],
      [['a.jar', at('curseforge', 'cf', '05')], ['b.jar', at('curseforge', 'cf', '05')]],
    );
    const rows = resolveWith([a, b], mr, cf, SAME_VERSION);
    expect(rows.map((r) => r.source)).toEqual(['modrinth', 'curseforge']);
    expect(rows.every((r) => r.duplicate && r.duplicateKey === 'modrinth:A')).toBe(true);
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
  const fabricApi: Dependency = { projectId: 'P7WACHOE', slug: 'fabric-api', title: 'Fabric API' };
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
  it.each([['fabric-api'], ['fabric_api'], ['Fabric-API']])(
    'is empty when a jar Modrinth did not identify has mod id %s',
    (modId) => {
      const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', upd]]);
      expect(resolve([jar('a.jar'), jar('f.jar', modId)], mr, null)[0].missingDeps).toEqual([]);
    },
  );
  it('is empty when CurseForge identified a jar as the same project', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', upd]]);
    const cfProject = ident('curseforge', '306612', old('curseforge'));
    cfProject.project.slug = 'fabric-api';
    const cf = data([['f.jar', cfProject]], [['f.jar', null]]);
    expect(resolve([jar('a.jar'), jar('f.jar')], mr, cf)[0].missingDeps).toEqual([]);
  });
  it('still warns when only an unrelated mod id is installed', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', upd]]);
    expect(resolve([jar('a.jar'), jar('f.jar', 'fabric-api-extras')], mr, null)[0].missingDeps).toEqual([fabricApi]);
  });
  it('still warns when the matching jar is disabled', () => {
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', upd]]);
    expect(resolve([jar('a.jar'), jar('f.jar.disabled', 'fabric-api')], mr, null)[0].missingDeps).toEqual([fabricApi]);
  });
  it('never matches a dependency with no slug by mod id', () => {
    const noSlug: Dependency = { projectId: 'X', slug: '', title: 'X' };
    const mr = data(
      [['a.jar', ident('modrinth', 'A', old('modrinth'))]],
      [['a.jar', build('modrinth', 'new', '2025-01-01T00:00:00Z', { requires: [noSlug] })]],
    );
    expect(resolve([jar('a.jar'), jar('f.jar', '')], mr, null)[0].missingDeps).toEqual([noSlug]);
  });
  it('is empty for non-update rows', () => {
    const cur = build('modrinth', 'old', '2024-01-01T00:00:00Z', { requires: [fabricApi] });
    const mr = data([['a.jar', ident('modrinth', 'A', old('modrinth'))]], [['a.jar', cur]]);
    expect(resolve([jar('a.jar')], mr, null)[0].missingDeps).toEqual([]);
  });
});

describe('resolve during a migration', () => {
  const j = jar('a.jar');
  const to = (minecraft: string, migrating: boolean): Lookup => ({ target: { minecraft, loader: 'fabric', channel: 'release' }, migrating });
  // The installed build is for 1.21.1 only; the target's build was published before it (multi-branch mod).
  const installed = (s: SourceId) => build(s, 'b1211', '2025-02-01T00:00:00Z', { gameVersions: ['1.21.1'] });
  const olderTarget = (s: SourceId) => build(s, 'b1214', '2024-12-05T00:00:00Z', { gameVersions: ['1.21.4'] });
  const cases: [SourceId, (cur: BuildRef, latest: BuildRef | null) => [SourceData, SourceData | null]][] = [
    ['modrinth', (cur, latest) => [data([['a.jar', ident('modrinth', 'A', cur)]], [['a.jar', latest]]), null]],
    ['curseforge', (cur, latest) => [empty, data([['a.jar', ident('curseforge', '9', cur)]], [['a.jar', latest]])]],
  ];

  for (const [source, sources] of cases) {
    it(`${source}: an older target build is an update when the current jar lacks the target version`, () => {
      const [mr, cf] = sources(installed(source), olderTarget(source));
      expect(resolveWith([j], mr, cf, to('1.21.4', true))[0]).toMatchObject({ status: 'update', source });
    });
    it(`${source}: the same older build is current when not migrating`, () => {
      const [mr, cf] = sources(installed(source), olderTarget(source));
      expect(resolveWith([j], mr, cf, to('1.21.1', false))[0]).toMatchObject({ status: 'current', source });
    });
    it(`${source}: a downgrade migration updates to the older build`, () => {
      const cur = build(source, 'b1214', '2025-02-01T00:00:00Z', { gameVersions: ['1.21.4'] });
      const target = build(source, 'b1211', '2024-08-01T00:00:00Z', { gameVersions: ['1.21.1'] });
      const [mr, cf] = sources(cur, target);
      expect(resolveWith([j], mr, cf, to('1.21.1', true))[0]).toMatchObject({ status: 'update', source });
    });
    it(`${source}: the same build id stays current during a migration`, () => {
      const [mr, cf] = sources(installed(source), installed(source));
      expect(resolveWith([j], mr, cf, to('1.21.4', true))[0]).toMatchObject({ status: 'current', source });
    });
    it(`${source}: the date guard applies when the current jar already lists the target version`, () => {
      const cur = build(source, 'multi', '2025-02-01T00:00:00Z', { gameVersions: ['1.21.1', '1.21.4'] });
      const [mr, cf] = sources(cur, olderTarget(source));
      expect(resolveWith([j], mr, cf, to('1.21.4', true))[0]).toMatchObject({ status: 'current', source });
      const [mr2, cf2] = sources(cur, build(source, 'newest', '2025-03-01T00:00:00Z', { gameVersions: ['1.21.4'] }));
      expect(resolveWith([j], mr2, cf2, to('1.21.4', true))[0]).toMatchObject({ status: 'update', source });
    });
    it(`${source}: no target build is still not ported during a migration`, () => {
      const [mr, cf] = sources(installed(source), null);
      expect(resolveWith([j], mr, cf, to('1.21.4', true))[0]).toMatchObject({ status: 'not_ported', source });
    });
  }
});

describe('resolve disabled jars', () => {
  const on = jar('a.jar');
  const off = jar('a-old.jar.disabled');

  it('resolves a disabled jar like any other', () => {
    const mr = data([['a-old.jar.disabled', ident('modrinth', 'A', old('modrinth'))]], [['a-old.jar.disabled', newer('modrinth')]]);
    expect(resolve([off], mr, null)[0]).toMatchObject({ status: 'update', duplicate: false, duplicateOfEnabled: false });
  });

  it('does not pair a disabled copy with the enabled one, but flags it', () => {
    const mr = data(
      [['a.jar', ident('modrinth', 'A', old('modrinth'))], ['a-old.jar.disabled', ident('modrinth', 'A', old('modrinth'))]],
      [['a.jar', newer('modrinth')], ['a-old.jar.disabled', newer('modrinth')]],
    );
    const [a, b] = resolve([on, off], mr, null);
    expect(a).toMatchObject({ duplicate: false, duplicateKey: null, duplicateOfEnabled: false });
    expect(b).toMatchObject({ duplicate: false, duplicateKey: null, duplicateOfEnabled: true });
  });

  it('flags a disabled copy found only by mod id', () => {
    const [, b] = resolve([jar('x.jar', 'xmod'), jar('x2.jar.disabled', 'xmod')], empty, null);
    expect(b.duplicateOfEnabled).toBe(true);
  });

  it('still pairs two enabled copies when a disabled one is also present', () => {
    const copy = jar('a-copy.jar');
    const mr = data([
      ['a.jar', ident('modrinth', 'A', old('modrinth'))],
      ['a-copy.jar', ident('modrinth', 'A', old('modrinth'))],
      ['a-old.jar.disabled', ident('modrinth', 'A', old('modrinth'))],
    ]);
    const rows = resolve([on, copy, off], mr, null);
    expect(rows.map((r) => r.duplicate)).toEqual([true, true, false]);
    expect(rows[2].duplicateOfEnabled).toBe(true);
  });

  it('a dependency that is only installed disabled still counts as missing', () => {
    const dep: Dependency = { projectId: 'FAPI', slug: 'fabric-api', title: 'Fabric API' };
    const mr = data(
      [['a.jar', ident('modrinth', 'A', old('modrinth'))], ['fapi.jar.disabled', ident('modrinth', 'FAPI', old('modrinth'))]],
      [['a.jar', build('modrinth', 'new', '2025-01-01T00:00:00Z', { requires: [dep] })]],
    );
    expect(resolve([on, jar('fapi.jar.disabled')], mr, null)[0].missingDeps).toEqual([dep]);
  });
});
