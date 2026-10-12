import { describe, expect, it } from 'vitest';
import type { GameVersion } from '../sources/types.ts';
import { formatCount, loaderLabel, versionOptions } from './format.ts';

const v = (version: string, type: GameVersion['type']): GameVersion => ({ version, type, date: '2024-01-01T00:00:00Z', major: false });
const versions = [v('1.21.4', 'release'), v('24w46a', 'snapshot'), v('1.21.1', 'release'), v('1.20.1', 'release')];

describe('versionOptions', () => {
  it('lists releases only, in order, when snapshots are off', () => {
    expect(versionOptions(versions, false, '1.21.1')).toEqual(['1.21.4', '1.21.1', '1.20.1']);
  });
  it('includes snapshots when the toggle is on', () => {
    expect(versionOptions(versions, true, '1.21.1')).toEqual(['1.21.4', '24w46a', '1.21.1', '1.20.1']);
  });
  it('keeps a current version that is a snapshot', () => {
    expect(versionOptions(versions, false, '24w46a')).toEqual(['1.21.4', '24w46a', '1.21.1', '1.20.1']);
  });
  it('adds a current version missing from the list at the top', () => {
    expect(versionOptions(versions, false, '1.19.2')).toEqual(['1.19.2', '1.21.4', '1.21.1', '1.20.1']);
  });
});

describe('loaderLabel', () => {
  it('names each loader', () => {
    expect(['fabric', 'quilt', 'forge', 'neoforge'].map((l) => loaderLabel(l as never))).toEqual(['Fabric', 'Quilt', 'Forge', 'NeoForge']);
  });
});

describe('formatCount', () => {
  it('groups digits', () => {
    expect(formatCount(1234)).toBe(new Intl.NumberFormat().format(1234));
  });
});
