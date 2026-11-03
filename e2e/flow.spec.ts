import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { expect, test, type Page } from '@playwright/test';
import { backupFolders, done, open, sha1, topLevel, updateBar } from './support/helpers.ts';
import { mockModrinth } from './support/mocks.ts';
import { readFolder } from './support/opfs.ts';
import { catalog } from './support/scenarios.ts';

const NEW_JARS = ['sodium-fabric-0.6.5.jar', 'iris-fabric-1.8.8+mc1.21.1.jar', 'lithium-fabric-0.14.3.jar'];
const OLD_JARS = ['sodium-fabric-0.6.0+mc1.21.1.jar', 'iris-fabric-1.8.1+mc1.21.1.jar', 'lithium-fabric-0.13.0.jar'];

/** Scan → review → update → restore; the folder ends exactly as it started. Returns the Update-to-Done time in ms. */
async function scanUpdateRestore(page: Page): Promise<number> {
  await open(page);
  const start = await readFolder(page);
  const original = topLevel(start);
  expect(Object.keys(original)).toHaveLength(7);

  await expect(page.getByRole('button', { name: 'Updates 3' })).toBeVisible({ timeout: 10_000 });
  const update = updateBar(page).getByRole('button', { name: 'Update 3 Mods' });
  await expect(update).toBeEnabled();
  const began = Date.now();
  await update.click();
  await expect(done(page)).toContainText('3 updated · 0 disabled');
  const elapsed = Date.now() - began;

  const updated = await readFolder(page);
  expect(Object.keys(topLevel(updated))).toEqual(expect.arrayContaining(NEW_JARS));
  expect(backupFolders(updated).size).toBe(1);

  await done(page).getByRole('button', { name: 'Restore Previous Versions' }).click();
  await expect(page.getByRole('status').getByText('Restored 3 files from the last update.')).toBeVisible();
  await expect.poll(async () => topLevel(await readFolder(page))).toEqual(original);
  const restored = await readFolder(page);
  expect(Object.keys(restored).filter((p) => p.startsWith('.lattice-backup'))).toEqual([]);
  expect(restored).toEqual(start);
  return elapsed;
}

test('journey: scan, review, update, restore leaves the folder as it started', async ({ page }) => {
  await scanUpdateRestore(page);
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('journey: reaches Done within 5 s of clicking Update', async ({ page }) => {
    const elapsed = await scanUpdateRestore(page);
    expect(elapsed).toBeLessThan(5000);
  });
});

test('journey: without the File System Access API, a picked folder updates to a zip download', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  });
  const { jars } = await mockModrinth(page, { scenario: 'basic' });

  const dir = mkdtempSync(join(tmpdir(), 'lattice-'));
  try {
    const mods = join(dir, 'mods');
    mkdirSync(join(mods, 'sub'), { recursive: true });
    for (const [name, bytes] of Object.entries(jars)) writeFileSync(join(mods, name), bytes);
    writeFileSync(join(mods, 'sub', 'ignored.jar'), jars[OLD_JARS[0]]);
    writeFileSync(join(mods, 'x.jar.disabled'), jars[OLD_JARS[0]]);

    await page.goto('/');
    await page.locator('input[type=file][webkitdirectory]').setInputFiles(mods);
    await expect(page.locator('[data-row]')).toHaveCount(8, { timeout: 10_000 });
    // A disabled copy of an enabled mod is listed and flagged, but left alone.
    const copy = page.locator('[data-row]').filter({ hasText: 'x.jar.disabled' });
    await expect(copy).toContainText('Disabled');
    await expect(copy).toContainText('Also installed enabled');
    await expect(copy.getByRole('checkbox')).not.toBeChecked();

    await updateBar(page).getByRole('button', { name: 'Update 3 Mods' }).click();
    await expect(done(page)).toContainText('3 updated · 0 disabled');
    const download = page.waitForEvent('download');
    await done(page).getByRole('link', { name: 'Download Updated Folder (.zip)' }).click();
    const zipPath = join(dir, 'out.zip');
    await (await download).saveAs(zipPath);

    const entries = unzipSync(new Uint8Array(readFileSync(zipPath)));
    const unchanged = Object.keys(jars).filter((j) => !OLD_JARS.includes(j));
    expect(Object.keys(entries).sort()).toEqual([...unchanged, ...NEW_JARS, 'x.jar.disabled', 'CHANGES.txt'].sort());

    const built = new Map([...catalog().files].map(([path, f]) => [decodeURIComponent(path.split('/').at(-1)!), f.bytes]));
    for (const name of NEW_JARS) expect(sha1(entries[name])).toBe(sha1(built.get(name)!));
    for (const name of unchanged) expect(sha1(entries[name])).toBe(sha1(jars[name]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
