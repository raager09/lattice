import { describe, expect, it } from 'vitest';
import {
  canDropFolders, folderFromDrop, isDisabledJarName, isModJarName, isSafeJarName, isSafeModFileName, nameForms, ReadOnlyFolderError,
} from './index.ts';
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
  it('accepts disabled jars (.jar.disabled) case-insensitively', () => {
    expect(isModJarName('a.jar.disabled')).toBe(true);
    expect(isModJarName('B.JAR.DISABLED')).toBe(true);
  });
  it('rejects other names', () => {
    expect(isModJarName('a.zip')).toBe(false);
    expect(isModJarName('.jar')).toBe(false);
    expect(isModJarName('.jar.disabled')).toBe(false);
    expect(isModJarName('a.disabled')).toBe(false);
    expect(isModJarName('a.zip.disabled')).toBe(false);
  });
});

describe('disabled jar names', () => {
  it('tells disabled from enabled', () => {
    expect(isDisabledJarName('a.jar.disabled')).toBe(true);
    expect(isDisabledJarName('a.jar')).toBe(false);
    expect(isDisabledJarName('a.disabled')).toBe(false);
  });
  it('nameForms gives the enabled and disabled spelling of either', () => {
    expect(nameForms('a.jar')).toEqual(['a.jar', 'a.jar.disabled']);
    expect(nameForms('a.jar.disabled')).toEqual(['a.jar', 'a.jar.disabled']);
  });
  it('isSafeJarName stays strict; isSafeModFileName also takes a safe disabled name', () => {
    expect(isSafeJarName('a.jar.disabled')).toBe(false);
    expect(isSafeModFileName('a.jar.disabled')).toBe(true);
    expect(isSafeModFileName('a.jar')).toBe(true);
    expect(isSafeModFileName('.lattice-backup.jar.disabled')).toBe(false);
    expect(isSafeModFileName('x/a.jar.disabled')).toBe(false);
    expect(isSafeModFileName('a.zip.disabled')).toBe(false);
  });
});

describe('isSafeJarName', () => {
  it('accepts plain top-level jar names', () => {
    expect(isSafeJarName('sodium-fabric-0.6.5+mc1.21.4.jar')).toBe(true);
    expect(isSafeJarName('B.JAR')).toBe(true);
  });
  it.each(['.lattice-backup', '.x.jar', '.', '..', '../x.jar', 'sub/x.jar', 'sub\\x.jar', 'x\u0000.jar', 'x\n.jar', 'x\u007f.jar', 'x.jar.disabled', ''])(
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
        fileAt('c.jar', 'mods/.lattice-backup/x/c.jar'),
        fileAt('d.jar.disabled', 'mods/d.jar.disabled'),
      ],
      'mods',
    );
    expect((await folder.listJars()).map((f) => f.name)).toEqual(['a.jar', 'd.jar.disabled']);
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

// Minimal stand-ins for the entries `DataTransferItem.webkitGetAsEntry()` returns (Firefox, Safari).
function fileEntry(name: string) {
  return { name, isFile: true, isDirectory: false, file: (ok: (f: File) => void) => ok(new File([name], name)) };
}
function dirEntry(name: string, batches: object[][]) {
  return {
    name, isFile: false, isDirectory: true,
    createReader: () => {
      const queue = [...batches];
      return { readEntries: (ok: (e: object[]) => void) => setTimeout(() => ok(queue.shift() ?? [])) };
    },
  };
}
/** A DataTransfer whose single item exposes only `webkitGetAsEntry` (no getAsFileSystemHandle). */
function entryDrop(entry: object, files: File[] = []): DataTransfer {
  let live = true; // like a real DataTransfer, items are unusable once the event handler returns
  queueMicrotask(() => { live = false; });
  const item = { webkitGetAsEntry: () => (live ? entry : null) };
  return { items: [item], files } as unknown as DataTransfer;
}

describe('folderFromDrop without getAsFileSystemHandle', () => {
  it("reads a dropped directory's top-level jars, across reader batches", async () => {
    const dir = dirEntry('mods', [
      [fileEntry('a.jar'), fileEntry('notes.txt'), dirEntry('config', [[fileEntry('nested.jar')]])],
      [fileEntry('B.JAR')],
    ]);
    const folder = await folderFromDrop(entryDrop(dir, [new File([], 'mods')]));
    expect(folder?.name).toBe('mods');
    expect(folder?.writable).toBe(false);
    expect((await folder!.listJars()).map((f) => f.name)).toEqual(['a.jar', 'B.JAR']);
  });

  it('gives null for a dropped directory without jars', async () => {
    expect(await folderFromDrop(entryDrop(dirEntry('empty', [[fileEntry('readme.md')]])))).toBeNull();
  });

  it('still takes dropped jar files', async () => {
    const folder = await folderFromDrop(entryDrop(fileEntry('a.jar'), [new File(['x'], 'a.jar'), new File(['x'], 'b.txt')]));
    expect((await folder!.listJars()).map((f) => f.name)).toEqual(['a.jar']);
  });
});

describe('canDropFolders', () => {
  it('is true when a dropped item can be read as a handle or an entry', () => {
    expect(canDropFolders({ prototype: { getAsFileSystemHandle() {} } })).toBe(true);
    expect(canDropFolders({ prototype: { webkitGetAsEntry() {} } })).toBe(true);
    expect(canDropFolders({ prototype: {} })).toBe(false);
    expect(canDropFolders(undefined)).toBe(false);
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
