import type { Page } from '@playwright/test';

/** Name of the OPFS directory that stands in for the user's `mods` folder. */
export const FOLDER = 'mods';

/** Runs before every page script: the folder picker resolves to the OPFS `mods` directory. */
function fakeDirectoryPicker(folder: string): void {
  Object.defineProperty(window, 'showDirectoryPicker', {
    configurable: true,
    writable: true,
    value: async () => (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true }),
  });
}

/**
 * Replaces the OPFS `mods` folder with `jars` and makes `showDirectoryPicker` return it.
 *
 * Navigates to `/` to write the files. The folder lives in the context's origin storage, so it
 * survives `page.reload()` and later navigations; the picker override is an init script and is
 * re-installed on each of them.
 */
export async function installFolder(page: Page, jars: Record<string, Uint8Array>): Promise<void> {
  await page.addInitScript(fakeDirectoryPicker, FOLDER);
  await page.goto('/');
  const files = Object.entries(jars).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')]);
  await page.evaluate(
    async ({ folder, files }) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(folder, { recursive: true }).catch(() => {});
      const dir = await root.getDirectoryHandle(folder, { create: true });
      for (const [name, base64] of files) {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await writable.write(bytes);
        await writable.close();
      }
    },
    { folder: FOLDER, files },
  );
}

/**
 * Every file under the OPFS `mods` folder, recursively: `/`-joined path relative to the folder
 * (e.g. `.lattice-backup/<ts>/manifest.json`) → lowercase hex SHA-1.
 */
export async function readFolder(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async (folder) => {
    const out: Record<string, string> = {};
    const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
    async function walk(dir: FileSystemDirectoryHandle, prefix: string): Promise<void> {
      for await (const [name, entry] of dir.entries()) {
        if (entry.kind === 'directory') {
          await walk(entry as FileSystemDirectoryHandle, `${prefix}${name}/`);
        } else {
          const bytes = await (await (entry as FileSystemFileHandle).getFile()).arrayBuffer();
          out[`${prefix}${name}`] = hex(await crypto.subtle.digest('SHA-1', bytes));
        }
      }
    }
    const root = await navigator.storage.getDirectory();
    await walk(await root.getDirectoryHandle(folder, { create: true }), '');
    return out;
  }, FOLDER);
}
