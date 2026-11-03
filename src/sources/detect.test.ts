import { describe, expect, it } from 'vitest';
import { detectEnvironment } from './detect';
import type { BuildRef, GameVersion, Identified, JarId, Loader, ScannedJar } from './types';

const versions: GameVersion[] = [
  { version: '1.21.1', type: 'release', date: '2024-08-08', major: false },
  { version: '1.21', type: 'release', date: '2024-06-13', major: true },
  { version: '1.20.1', type: 'release', date: '2023-06-12', major: false },
];

let n = 0;
function jar(loader: Loader | null, mcRange: string | null = null, disabled = false): ScannedJar {
  const id = `m${n++}.jar${disabled ? '.disabled' : ''}`;
  return {
    id, fileName: id, size: 1, sha1: id, cfFingerprint: 0, disabled,
    meta: loader ? { modId: id, displayName: id, version: '1', loader, mcRange } : null,
  };
}
function ident(gameVersions: string[]): Identified {
  return { project: {} as Identified['project'], current: { gameVersions } as BuildRef };
}
function mrFor(jars: ScannedJar[], gv: string[][]): Map<JarId, Identified> {
  return new Map(jars.map((j, i) => [j.id, ident(gv[i % gv.length])]));
}
const many = (loader: Loader, count: number) => Array.from({ length: count }, () => jar(loader));

describe('detectEnvironment loader', () => {
  it('picks the majority loader', () => {
    const jars = [...many('fabric', 10), ...many('forge', 2)];
    const env = detectEnvironment(jars, mrFor(jars, [['1.21']]), versions);
    expect(env.loader).toBe('fabric');
    expect(env.mixed).toBe(false);
  });
  it('fabric majority plus a quilt-only jar gives quilt, with fabric agreeing', () => {
    const jars = [...many('fabric', 9), ...many('quilt', 1)];
    const env = detectEnvironment(jars, mrFor(jars, [['1.21']]), versions);
    expect(env.loader).toBe('quilt');
    expect(env.mixed).toBe(false);
  });
  it('is mixed when loader agreement is below 0.8', () => {
    const jars = [...many('fabric', 7), ...many('forge', 3)];
    const env = detectEnvironment(jars, mrFor(jars, [['1.21']]), versions);
    expect(env.loader).toBe('fabric');
    expect(env.mixed).toBe(true);
  });
  it('8/10 loader agreement is not mixed', () => {
    const jars = [...many('forge', 8), ...many('fabric', 2)];
    expect(detectEnvironment(jars, mrFor(jars, [['1.21']]), versions).mixed).toBe(false);
  });
  it('ignores jars without metadata in agreement', () => {
    const jars = [...many('fabric', 4), jar(null), jar(null)];
    expect(detectEnvironment(jars, mrFor(jars, [['1.21']]), versions).mixed).toBe(false);
  });
  it('defaults to fabric and mixed with no metadata at all', () => {
    const jars = [jar(null), jar(null)];
    const env = detectEnvironment(jars, new Map(), versions);
    expect(env.loader).toBe('fabric');
    expect(env.mixed).toBe(true);
  });
});

describe('detectEnvironment minecraft', () => {
  it('picks the version in most gameVersions lists', () => {
    const jars = many('fabric', 3);
    const env = detectEnvironment(jars, mrFor(jars, [['1.20.1'], ['1.21'], ['1.21', '1.20.1']]), versions);
    expect(env.minecraft).toBe('1.21');
  });
  it('breaks ties toward the newest version in the list', () => {
    const jars = many('fabric', 4);
    const env = detectEnvironment(jars, mrFor(jars, [['1.21', '1.21.1']]), versions);
    expect(env.minecraft).toBe('1.21.1');
    expect(env.mixed).toBe(false);
  });
  it('ignores versions unknown to the list when tie-breaking', () => {
    const jars = many('fabric', 2);
    const env = detectEnvironment(jars, mrFor(jars, [['9.9.9', '1.20.1']]), versions);
    expect(env.minecraft).toBe('1.20.1');
  });
  it('is mixed when version agreement is below 0.8', () => {
    const jars = many('fabric', 10);
    const gv = [...Array(7).fill(['1.21']), ...Array(3).fill(['1.20.1'])];
    expect(detectEnvironment(jars, mrFor(jars, gv), versions)).toMatchObject({ minecraft: '1.21', mixed: true });
  });
  it('8/10 version agreement is not mixed', () => {
    const jars = many('fabric', 10);
    const gv = [...Array(8).fill(['1.21']), ...Array(2).fill(['1.20.1'])];
    expect(detectEnvironment(jars, mrFor(jars, gv), versions)).toMatchObject({ minecraft: '1.21', mixed: false });
  });
});

describe('detectEnvironment fallback (no identified jars)', () => {
  it('uses the release appearing literally in most mcRange strings', () => {
    const jars = [jar('fabric', '~1.20.1'), jar('fabric', '>=1.20.1'), jar('fabric', '1.21')];
    const env = detectEnvironment(jars, new Map(), versions);
    expect(env.minecraft).toBe('1.20.1');
    expect(env.mixed).toBe(true);
  });
  it('does not match 1.21 inside 1.21.1', () => {
    const jars = [jar('fabric', '1.21.1'), jar('fabric', '1.21.1')];
    const env = detectEnvironment(jars, new Map(), versions);
    expect(env.minecraft).toBe('1.21.1');
    expect(env.mixed).toBe(false);
  });
  it('1.21 does not match when only 1.21.1 is present', () => {
    const only121: GameVersion[] = [versions[1]];
    const env = detectEnvironment([jar('fabric', '1.21.1')], new Map(), only121);
    expect(env.minecraft).toBe('1.21');
    expect(env.mixed).toBe(true); // no literal match: newest release fallback
  });
  it('falls back to the newest release, mixed, when nothing matches', () => {
    const snap: GameVersion = { version: '25w01a', type: 'snapshot', date: '2025-01-01', major: false };
    const env = detectEnvironment([jar('fabric', '>=9.9')], new Map(), [snap, ...versions]);
    expect(env).toEqual({ loader: 'fabric', minecraft: '1.21.1', mixed: true });
  });
});

describe('detectEnvironment with disabled jars', () => {
  it('ignores disabled jars for the loader', () => {
    const on = [jar('fabric', '1.21.1'), jar('fabric', '1.21.1')];
    const off = [jar('forge', '1.20.1', true), jar('forge', '1.20.1', true), jar('forge', '1.20.1', true)];
    expect(detectEnvironment([...on, ...off], new Map(), versions)).toEqual({ loader: 'fabric', minecraft: '1.21.1', mixed: false });
  });

  it("ignores disabled jars' Modrinth versions for Minecraft", () => {
    const on = [jar('fabric'), jar('fabric')];
    const off = [jar('fabric', null, true), jar('fabric', null, true), jar('fabric', null, true)];
    const mr = new Map([
      ...on.map((j) => [j.id, ident(['1.21.1'])] as const),
      ...off.map((j) => [j.id, ident(['1.20.1'])] as const),
    ]);
    expect(detectEnvironment([...on, ...off], mr, versions)).toMatchObject({ minecraft: '1.21.1', mixed: false });
  });
});
