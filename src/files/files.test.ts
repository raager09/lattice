import { describe, expect, it } from 'vitest';
import { isModJarName, isSafeJarName, ReadOnlyFolderError } from './index.ts';
import { createFallbackFolder } from './fallback.ts';
import { createMemoryFolder } from '../../tests/support/memory-folder.ts';

function fileAt(name: string, relativePath?: string): File {
  const f = new File(['x'], name);
  if (relativePath !== undefined) {
    Object.defineProperty(f, 'webkitRelativePath', { value: relativePath });
  }
  return f;
}

describe('isModJarName', () => {
  it('accepts .jar case-insensitively', () => {
    expect(isModJarName('a.jar')).toBe(true);
    expect(isModJarName('B.JAR')).toBe(true);
  });
  it('rejects other names', () => {
    expect(isModJarName('a.jar.disabled')).toBe(false);
    expect(isModJarName('a.zip')).toBe(false);
    expect(isModJarName('.jar')).toBe(false);
  });
});

describe('isSafeJarName', () => {
  it('accepts plain top-level jar names', () => {
    expect(isSafeJarName('sodium-fabric-0.6.5+mc1.21.4.jar')).toBe(true);
    expect(isSafeJarName('B.JAR')).toBe(true);
  });
  it.each(['.modsync-backup', '.x.jar', '.', '..', '../x.jar', 'sub/x.jar', 'sub\\x.jar', 'x\u0000.jar', 'x\n.jar', 'x\u007f.jar', 'x.jar.disabled', ''])(
    'rejects %j',
    (name) => {
      expect(isSafeJarName(name)).toBe(false);
    },
  );
});

describe('createFallbackFolder', () => {
  it('lists only top-level jars of a picked folder', async () => {
    const folder = createFallbackFolder(
      [
        fileAt('a.jar', 'mods/a.jar'),
        fileAt('b.jar', 'mods/sub/b.jar'),
        fileAt('c.jar', 'mods/.modsync-backup/x/c.jar'),
        fileAt('d.jar.disabled', 'mods/d.jar.disabled'),
      ],
      'mods',
    );
    expect((await folder.listJars()).map((f) => f.name)).toEqual(['a.jar']);
  });

  it('treats dropped files (no relative path) as top level', async () => {
    const folder = createFallbackFolder([fileAt('a.jar'), fileAt('b.jar', '')], 'dropped files');
    expect((await folder.listJars()).map((f) => f.name)).toEqual(['a.jar', 'b.jar']);
  });

  it('is read-only', async () => {
    const folder = createFallbackFolder([], 'mods');
    expect(folder.writable).toBe(false);
    await expect(folder.write(['a.jar'], new Blob(['x']))).rejects.toBeInstanceOf(ReadOnlyFolderError);
    await expect(folder.read(['a.jar'])).rejects.toBeInstanceOf(ReadOnlyFolderError);
    await expect(folder.remove(['a.jar'])).rejects.toBeInstanceOf(ReadOnlyFolderError);
    await expect(folder.list([])).rejects.toBeInstanceOf(ReadOnlyFolderError);
    await expect(folder.ensurePermission()).resolves.toBe(true);
  });
});

describe('createMemoryFolder', () => {
  it('round-trips writes and reads', async () => {
    const folder = createMemoryFolder({});
    await folder.write(['x', 'y.jar'], new Blob(['hello']));
    const file = await folder.read(['x', 'y.jar']);
    expect(file?.name).toBe('y.jar');
    expect(await file?.text()).toBe('hello');
    expect(await folder.read(['nope.jar'])).toBeNull();
  });

  it('derives directory listings from keys', async () => {
    const folder = createMemoryFolder({ 'a.jar': 'a' });
    await folder.write(['x', 'y.jar'], new Blob(['1']));
    expect(await folder.list([])).toEqual(
      expect.arrayContaining([
        { name: 'x', kind: 'directory' },
        { name: 'a.jar', kind: 'file' },
      ]),
    );
    expect(await folder.list(['x'])).toEqual([{ name: 'y.jar', kind: 'file' }]);
    expect(await folder.list(['missing'])).toEqual([]);
  });

  it('removes directories recursively and ignores missing paths', async () => {
    const folder = createMemoryFolder({ 'x/y.jar': 'y', 'x/z/w.jar': 'w', 'keep.jar': 'k' });
    await folder.remove(['x']);
    await folder.remove(['nothing']);
    expect(Object.keys(folder.snapshot())).toEqual(['keep.jar']);
  });

  it('snapshot returns a fresh copy', async () => {
    const folder = createMemoryFolder({ 'a.jar': 'abc' });
    const snap = folder.snapshot();
    snap['a.jar'][0] = 0;
    expect(folder.snapshot()['a.jar'][0]).toBe(97);
  });

  it('injects failures per operation', async () => {
    const folder = createMemoryFolder(
      { 'a.jar': 'a' },
      { failOn: (op, path) => op === 'write' && path[0] === 'bad.jar' },
    );
    await expect(folder.write(['bad.jar'], new Blob(['x']))).rejects.toThrow('injected');
    await expect(folder.write(['ok.jar'], new Blob(['x']))).resolves.toBeUndefined();
    await expect(folder.read(['a.jar'])).resolves.not.toBeNull();
  });
});
