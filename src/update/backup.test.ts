import { describe, expect, it } from 'vitest';
import type { FolderAccess, RelPath } from '../files/index.ts';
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

/** Resolves every path case-insensitively against what exists, like Windows and macOS. */
function caseInsensitive(inner: ReturnType<typeof createMemoryFolder>): FolderAccess {
  const resolve = (p: RelPath): RelPath => {
    const key = p.join('/').toLowerCase();
    const hit = Object.keys(inner.snapshot()).find((k) => k.toLowerCase() === key);
    return hit ? hit.split('/') : p;
  };
  return {
    ...inner,
    read: (p) => inner.read(resolve(p)),
    write: (p, d) => inner.write(resolve(p), d),
    remove: (p) => inner.remove(resolve(p)),
  };
}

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
      app: 'lattice',
      created: '2026-10-11T21:04:33.120Z',
      from,
      to,
      changes: [{ action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' }],
    });
  });

  it('never overwrites a copy it already made', async () => {
    const folder = createMemoryFolder({ 'a.jar': 'orig' });
    const s = openBackup(folder, from, to, now);
    await s.backupFile('a.jar');
    await folder.write(['a.jar'], new Blob(['changed']));
    await s.backupFile('a.jar');
    expect(dec(folder.snapshot()[`${BACKUP_DIR}/2026-10-11T21-04-33/a.jar`])).toBe('orig');
  });

  it('never overwrites a copy in another letter case on a case-insensitive filesystem', async () => {
    const inner = createMemoryFolder({ 'a.jar': 'orig' });
    const folder = caseInsensitive(inner);
    const s = openBackup(folder, from, to, now);
    await s.backupFile('a.jar');
    await folder.write(['a.jar'], new Blob(['changed']));
    await s.backupFile('A.JAR'); // the same file
    const snap = inner.snapshot();
    expect(dec(snap[`${BACKUP_DIR}/2026-10-11T21-04-33/a.jar`])).toBe('orig');
    expect(snap[`${BACKUP_DIR}/2026-10-11T21-04-33/A.JAR`]).toBeUndefined();
  });

  it('backs up both of two names that differ only in case on a case-sensitive filesystem', async () => {
    const folder = createMemoryFolder({ 'A.jar': 'upper', 'a.jar': 'lower' });
    const s = openBackup(folder, from, to, now);
    await s.backupFile('A.jar');
    await s.backupFile('a.jar');
    const snap = folder.snapshot();
    expect(dec(snap[`${BACKUP_DIR}/2026-10-11T21-04-33/A.jar`])).toBe('upper');
    expect(dec(snap[`${BACKUP_DIR}/2026-10-11T21-04-33/a.jar`])).toBe('lower');
  });

  it('keeps a backup copy that is already in the folder', async () => {
    const folder = createMemoryFolder({ 'a.jar': 'changed', [`${BACKUP_DIR}/2026-10-11T21-04-33/a.jar`]: 'orig' });
    await openBackup(folder, from, to, now).backupFile('a.jar');
    expect(dec(folder.snapshot()[`${BACKUP_DIR}/2026-10-11T21-04-33/a.jar`])).toBe('orig');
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
    JSON.stringify({ app: 'lattice', created, from, to, changes: [] });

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
  const mf = (changes: unknown[]) => JSON.stringify({ app: 'lattice', created: 'c', from, to, changes });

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

  it('never removes a `new` that is not a plain top-level jar name', async () => {
    const older = `${BACKUP_DIR}/2026-10-01T10-00-00`;
    const folder = createMemoryFolder({
      'a2.jar': 'newA',
      [`${older}/z.jar`]: 'olderBackup',
      [`${older}/manifest.json`]: mf([]),
      [`${dir}/a.jar`]: 'origA',
      [`${dir}/x.jar`]: 'origX',
      [`${dir}/manifest.json`]: mf([
        { action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' },
        { action: 'updated', old: 'x.jar', new: BACKUP_DIR, source: 'modrinth' },
      ]),
    });
    expect(await restoreLatest(folder)).toEqual({ restored: 2 });
    const snap = folder.snapshot();
    expect(dec(snap['a.jar'])).toBe('origA');
    expect(dec(snap['x.jar'])).toBe('origX');
    expect(snap['a2.jar']).toBeUndefined();
    expect(dec(snap[`${older}/z.jar`])).toBe('olderBackup');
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

  it('retries successfully after a failed write of old', async () => {
    let fail = true;
    const folder = createMemoryFolder(
      {
        'a2.jar': 'newbytes',
        [`${dir}/a.jar`]: 'orig',
        [`${dir}/manifest.json`]: mf([{ action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' }]),
      },
      { failOn: (op, p) => fail && op === 'write' && p[0] === 'a.jar' },
    );
    await expect(restoreLatest(folder)).rejects.toThrow('injected');
    expect(folder.snapshot()['a2.jar']).toBeUndefined();
    expect(folder.snapshot()[`${dir}/a.jar`]).toBeDefined();
    expect(folder.snapshot()[`${dir}/manifest.json`]).toBeDefined();

    fail = false;
    expect(await restoreLatest(folder)).toEqual({ restored: 1 });
    const snap = folder.snapshot();
    expect(dec(snap['a.jar'])).toBe('orig');
    expect(Object.keys(snap)).toEqual(['a.jar']);
  });

  it('deletes nothing when the backup copy is unreadable', async () => {
    const inner = createMemoryFolder({
      'a2.jar': 'newbytes',
      [`${dir}/a.jar`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'updated', old: 'a.jar', new: 'a2.jar', source: 'modrinth' }]),
    });
    const folder = {
      ...inner,
      async read(path: string[]) {
        const f = await inner.read(path);
        if (f && path[0] === BACKUP_DIR && path[path.length - 1] === 'a.jar') {
          const broken = Object.create(f) as File;
          Object.defineProperty(broken, 'arrayBuffer', { value: () => Promise.reject(new Error('unreadable')) });
          Object.defineProperty(broken, 'stream', { value: () => { throw new Error('unreadable'); } });
          return broken;
        }
        return f;
      },
    };
    await expect(restoreLatest(folder)).rejects.toThrow('unreadable');
    const snap = inner.snapshot();
    expect(dec(snap['a2.jar'])).toBe('newbytes');
    expect(snap[`${dir}/a.jar`]).toBeDefined();
    expect(snap[`${dir}/manifest.json`]).toBeDefined();
  });
});

describe('disabled jar names', () => {
  const dir = `${BACKUP_DIR}/2026-10-11T21-04-33`;
  const mf = (changes: unknown[]) => JSON.stringify({ app: 'lattice', created: 'c', from, to, changes });

  it('backs up a .jar.disabled file under its exact name', async () => {
    const folder = createMemoryFolder({ 'a.jar.disabled': 'orig' });
    const session = openBackup(folder, from, to, new Date('2026-10-11T21:04:33.120Z'));
    await session.backupFile('a.jar.disabled');
    expect(dec(folder.snapshot()[`${dir}/a.jar.disabled`])).toBe('orig');
  });

  it('restore removes the disabled new jar and brings back the disabled old one', async () => {
    const folder = createMemoryFolder({
      'a2.jar.disabled': 'newbytes',
      [`${dir}/a.jar.disabled`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'updated', old: 'a.jar.disabled', new: 'a2.jar.disabled', source: 'modrinth' }]),
    });
    expect(await restoreLatest(folder)).toEqual({ restored: 1 });
    const snap = folder.snapshot();
    expect(Object.keys(snap)).toEqual(['a.jar.disabled']);
    expect(dec(snap['a.jar.disabled'])).toBe('orig');
  });

  it('never removes a disabled-looking `new` that is not a plain name', async () => {
    const folder = createMemoryFolder({
      'keep/x.jar.disabled': 'k',
      [`${dir}/a.jar.disabled`]: 'orig',
      [`${dir}/manifest.json`]: mf([{ action: 'updated', old: 'a.jar.disabled', new: 'keep/x.jar.disabled', source: 'modrinth' }]),
    });
    await restoreLatest(folder);
    expect(dec(folder.snapshot()['keep/x.jar.disabled'])).toBe('k');
  });
});
