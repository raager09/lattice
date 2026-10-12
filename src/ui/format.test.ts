import { describe, expect, it } from 'vitest';
import type { GameVersion } from '../sources/types.ts';
import type { ManifestChange } from '../update/backup.ts';
import type { UpdateResult } from '../update/updater.ts';
import { doneSummary, formatCount, loaderLabel, planLabel, updateLabel, versionOptions } from './format.ts';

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

describe('updateLabel', () => {
  it('uses the singular for one mod', () => {
    expect(updateLabel(1)).toBe('Update 1 Mod');
  });
  it('uses the plural otherwise', () => {
    expect(updateLabel(9)).toBe('Update 9 Mods');
    expect(updateLabel(1234)).toBe(`Update ${new Intl.NumberFormat().format(1234)} Mods`);
  });
});

describe('doneSummary', () => {
  const updated = (old: string): ManifestChange => ({ action: 'updated', old, new: `${old}.new`, source: 'modrinth' });
  const disabled = (old: string): ManifestChange => ({ action: 'disabled', old, new: null, source: null });

  it('counts updated and disabled changes and leaves out failures when there are none', () => {
    const r: UpdateResult = { session: null, changes: [updated('a'), updated('b'), disabled('c')], failed: [] };
    expect(doneSummary(r)).toBe('2 updated · 1 disabled');
  });
  it('adds the failed count when something failed', () => {
    const r: UpdateResult = { session: null, changes: [updated('a')], failed: [{ jarId: 'b', error: 'hash_mismatch' }] };
    expect(doneSummary(r)).toBe('1 updated · 0 disabled · 1 failed');
  });
  it('formats counts', () => {
    const r: UpdateResult = { session: null, changes: Array.from({ length: 1234 }, (_, i) => updated(String(i))), failed: [] };
    expect(doneSummary(r)).toBe(`${new Intl.NumberFormat().format(1234)} updated · 0 disabled`);
  });
});

describe('planLabel', () => {
  it('names the updates when there are any', () => {
    expect(planLabel(1, 0)).toBe('Update 1 Mod');
    expect(planLabel(3, 1)).toBe('Update 3 Mods');
  });
  it('names the disables when nothing is updated', () => {
    expect(planLabel(0, 1)).toBe('Disable 1 Mod');
    expect(planLabel(0, 4)).toBe('Disable 4 Mods');
  });
  it('says there is nothing to do for an empty plan', () => {
    expect(planLabel(0, 0)).toBe('Nothing to Update');
  });
});
