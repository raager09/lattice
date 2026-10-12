import { describe, expect, it } from 'vitest';
import { createMemoryFolder } from '../../tests/support/memory-folder.ts';
import {
  BACKUP_DIR,
  backupFolderName,
  findLatestBackup,
  openBackup,
  restoreLatest,
} from './backup.ts';

const from = { minecraft: '1.20.1', loader: 'fabric' } as const;
const to = { minecraft: '1.21.1', loader: 'fabric' } as const;
const now = new Date('2026-10-11T21:04:33.120Z');
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe('backupFolderName', () => {
  it('formats UTC without colons or millis', () => {
    expect(backupFolderName(now)).toBe('2026-10-11T21-04-33');
  });
});

describe('openBackup', () => {
  it('writes nothing until first use', async () => {
    const folder = createMemoryFolder({ 'a.jar': 'x' });
    const s = openBackup(folder, from, to, now);
    expect(s.dir).toEqual([BACKUP_DIR, '2026-10-11T21-04-33']);
    expect(Object.keys(folder.snapshot())).toEqual(['a.jar']);
  });

  it('copies the jar and writes the manifest', async () => {
    const folder = createMemoryFolder({ 'a.jar': 'orig' });
    const s = openBackup(folder, from, to, now);
    await s.backupFile('a.jar');
    await s.record({ action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' });
    const snap = folder.snapshot();
    expect(dec(snap[`${BACKUP_DIR}/2026-10-11T21-04-33/a.jar`])).toBe('orig');
    const m = JSON.parse(dec(snap[`${BACKUP_DIR}/2026-10-11T21-04-33/manifest.json`]));
    expect(m).toEqual({
      app: 'modsync',
      created: '2026-10-11T21:04:33.120Z',
      from,
      to,
      changes: [{ action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' }],
    });
  });

  it('throws when the file to back up is missing', async () => {
    const s = openBackup(createMemoryFolder({}), from, to, now);
    await expect(s.backupFile('nope.jar')).rejects.toThrow();
  });

  it('does not lose back-to-back record calls', async () => {
    const folder = createMemoryFolder({});
    const s = openBackup(folder, from, to, now);
    const p1 = s.record({ action: 'disabled', old: 'a.jar', new: null, source: null });
    const p2 = s.record({ action: 'disabled', old: 'b.jar', new: null, source: null });
    await Promise.all([p1, p2]);
    const m = JSON.parse(dec(folder.snapshot()[`${BACKUP_DIR}/2026-10-11T21-04-33/manifest.json`]));
    expect(m.changes.map((c: { old: string }) => c.old)).toEqual(['a.jar', 'b.jar']);
  });
});

describe('findLatestBackup', () => {
  const manifest = (created: string) =>
    JSON.stringify({ app: 'modsync', created, from, to, changes: [] });

  it('picks the greatest valid folder and ignores bad ones', async () => {
    const folder = createMemoryFolder({
      [`${BACKUP_DIR}/2026-10-01T10-00-00/manifest.json`]: manifest('old'),
      [`${BACKUP_DIR}/2026-10-11T10-00-00/manifest.json`]: manifest('new'),
      [`${BACKUP_DIR}/2026-10-20T10-00-00/manifest.json`]: '{not json',
      [`${BACKUP_DIR}/2026-10-25T10-00-00/other.txt`]: 'x',
      [`${BACKUP_DIR}/2026-10-26T10-00-00/manifest.json`]: JSON.stringify({ app: 'other', changes: [] }),
    });
    const found = await findLatestBackup(folder);
    expect(found?.dir).toEqual([BACKUP_DIR, '2026-10-11T10-00-00']);
    expect(found?.manifest.created).toBe('new');
  });

  it('returns null with no backups', async () => {
    expect(await findLatestBackup(createMemoryFolder({ 'a.jar': 'x' }))).toBeNull();
  });
});

describe('restoreLatest', () => {
  const dir = `${BACKUP_DIR}/2026-10-11T21-04-33`;
  const mf = (changes: unknown[]) => JSON.stringify({ app: 'modsync', created: 'c', from, to, changes });

  it('returns null with no backups', async () => {
    expect(await restoreLatest(createMemoryFolder({}))).toBeNull();
  });

  it('reverses an update and removes the backup folder', async () => {
    const folder = createMemoryFolder({
      'a2.jar': 'newbytes',
      [`${dir}/a.jar`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' }]),
    });
    expect(await restoreLatest(folder)).toEqual({ restored: 1 });
    const snap = folder.snapshot();
    expect(Object.keys(snap)).toEqual(['a.jar']);
    expect(dec(snap['a.jar'])).toBe('orig');
  });

  it('overwrites on same-name update without removing', async () => {
    const folder = createMemoryFolder({
      'a.jar': 'newbytes',
      [`${dir}/a.jar`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'updated', old: 'a.jar', new: 'a.jar', source: 'modrinth' }]),
    });
    expect(await restoreLatest(folder)).toEqual({ restored: 1 });
    expect(dec(folder.snapshot()['a.jar'])).toBe('orig');
  });

  it('moves a disabled file back', async () => {
    const folder = createMemoryFolder({
      [`${dir}/a.jar`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'disabled', old: 'a.jar', new: null, source: null }]),
    });
    expect(await restoreLatest(folder)).toEqual({ restored: 1 });
    expect(dec(folder.snapshot()['a.jar'])).toBe('orig');
  });

  it('tolerates a missing new file', async () => {
    const folder = createMemoryFolder({
      [`${dir}/a.jar`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' }]),
    });
    expect(await restoreLatest(folder)).toEqual({ restored: 1 });
    expect(dec(folder.snapshot()['a.jar'])).toBe('orig');
  });

  it('skips changes whose backup copy is missing', async () => {
    const folder = createMemoryFolder({
      [`${dir}/manifest.json`]: mf([{ action: 'disabled', old: 'a.jar', new: null, source: null }]),
    });
    expect(await restoreLatest(folder)).toEqual({ restored: 0 });
  });

  it('keeps the backup intact when a write fails, and can be retried', async () => {
    const files = {
      [`${dir}/a.jar`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'disabled', old: 'a.jar', new: null, source: null }]),
    };
    const bad = createMemoryFolder(files, { failOn: (op, p) => op === 'write' && p[0] === 'a.jar' });
    await expect(restoreLatest(bad)).rejects.toThrow('injected');
    expect(bad.snapshot()[`${dir}/a.jar`]).toBeDefined();
  });
});
