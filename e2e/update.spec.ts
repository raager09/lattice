import { expect, test, type Page } from '@playwright/test';
import { mockModrinth } from './support/mocks.ts';
import { FOLDER, installFolder, readFolder } from './support/opfs.ts';
import { backupFolders, backups, bar, done, open, row, sha1, topLevel, updateBar } from './support/helpers.ts';

const SODIUM = 'sodium-fabric-0.6.0+mc1.21.1.jar';
const CONTINUITY = 'continuity-3.0.0+1.21.jar';
const NEW_JARS = ['sodium-fabric-0.6.5.jar', 'iris-fabric-1.8.8+mc1.21.1.jar', 'lithium-fabric-0.14.3.jar'];
const OLD_JARS = [SODIUM, 'iris-fabric-1.8.1+mc1.21.1.jar', 'lithium-fabric-0.13.0.jar'];

async function readManifest(page: Page, path: string): Promise<{ changes: { action: string; old: string }[] }> {
  const text = await page.evaluate(async ({ folder, path }) => {
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
    const parts = path.split('/');
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    return (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text();
  }, { folder: FOLDER, path });
  return JSON.parse(text);
}

test('Update N Mods shows progress, then Done with the jars swapped and backed up', async ({ page }) => {
  const { jars } = await open(page);
  // Each download waits until the test releases its project. Registered after the mock, so it runs first.
  const gates = new Map<string, () => void>();
  await page.route('https://cdn.modrinth.com/data/*/versions/**', async (route) => {
    const project = new URL(route.request().url()).pathname.split('/')[2].replace(/^P-/, '');
    await new Promise<void>((release) => gates.set(project, release));
    await route.fallback();
  });

  await expect(updateBar(page)).toContainText('Backups go to mods/.lattice-backup/');
  const button = updateBar(page).getByRole('button', { name: 'Update 3 Mods' });
  await expect(button).toBeEnabled();
  await button.click();

  await expect(updateBar(page).getByRole('button', { name: 'Updating…' })).toBeDisabled();
  await expect.poll(() => gates.size).toBe(3);
  await expect(page.locator('[data-row][data-progress="downloading"]')).toHaveCount(3);
  await expect(row(page, 'Sodium')).toContainText('Downloading…');
  for (const jar of OLD_JARS) await expect(bar(page, jar)).toHaveAttribute('data-progress', 'pending');
  await expect(bar(page, SODIUM)).toHaveCSS('opacity', '0.3');

  gates.get('sodium')!();
  await expect(bar(page, SODIUM)).toHaveAttribute('data-progress', 'done');
  await expect(bar(page, SODIUM)).toHaveCSS('opacity', '1');
  await expect(row(page, 'Sodium')).toHaveAttribute('data-progress', 'done');
  await expect(row(page, 'Sodium')).toContainText('Updated');
  await expect(bar(page, OLD_JARS[1])).toHaveAttribute('data-progress', 'pending');

  gates.get('iris')!();
  gates.get('lithium')!();
  await expect(done(page)).toContainText('3 updated · 0 disabled');
  await expect(done(page).getByRole('button', { name: 'Restore Previous Versions' })).toBeVisible();
  for (const jar of OLD_JARS) await expect(bar(page, jar)).toHaveAttribute('data-progress', 'done');

  const files = await readFolder(page);
  const kept = Object.keys(jars).filter((j) => !OLD_JARS.includes(j));
  expect(Object.keys(topLevel(files)).sort()).toEqual([...kept, ...NEW_JARS].sort());
  const folders = [...backupFolders(files)];
  expect(folders).toHaveLength(1);
  const backed = backups(files);
  expect(Object.keys(backed).sort()).toEqual([...OLD_JARS, 'manifest.json'].map((n) => folders[0] + n).sort());
  for (const jar of OLD_JARS) expect(backed[folders[0] + jar]).toBe(sha1(jars[jar]));
});

test('Restore Previous Versions puts the original jars back', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page);
  const original = topLevel(await readFolder(page));
  await page.getByRole('button', { name: 'Update 3 Mods' }).click();
  await expect(done(page)).toContainText('3 updated · 0 disabled');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await done(page).getByRole('button', { name: 'Restore Previous Versions' }).click();
  await expect(page.getByRole('status').getByText('Restored 3 files from the last update.')).toBeVisible();
  await expect.poll(async () => topLevel(await readFolder(page))).toEqual(original);
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review', { timeout: 10_000 });
});

test('a migration disables not-ported mods by default and says which loader to install', async ({ page }) => {
  await open(page);
  await expect(page.getByLabel("Disable mods that aren't ported")).toHaveCount(0);
  await page.getByLabel('Target version').selectOption('1.21.4');
  await expect(page.getByRole('button', { name: 'Not ported 1' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel("Disable mods that aren't ported")).toBeChecked({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Update 3 Mods' }).click();
  await expect(done(page)).toContainText('3 updated · 1 disabled');
  await expect(done(page)).toContainText('Install Fabric for Minecraft 1.21.4 in your launcher before you play.');

  const files = await readFolder(page);
  expect(files[CONTINUITY]).toBeUndefined();
  const [folder] = backupFolders(files);
  expect(files[folder + CONTINUITY]).toBeDefined();
});

test('a migration updates a multi-branch mod whose target build is older than the installed one', async ({ page }) => {
  const OLD = 'ferritecore-7.0.2+1.21.1-fabric.jar';
  const NEW = 'ferritecore-7.1.0+1.21.4-fabric.jar';
  const { jars } = await mockModrinth(page, { scenario: 'multibranch' });
  await installFolder(page, jars);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Current 2' })).toBeVisible({ timeout: 10_000 });

  await page.getByLabel('Target version').selectOption('1.21.4');
  await expect(page.getByRole('button', { name: 'Updates 1' })).toBeVisible({ timeout: 10_000 });
  await expect(row(page, 'FerriteCore')).toContainText('7.1.0+1.21.4');
  await page.getByRole('button', { name: 'Update 1 Mod' }).click();
  await expect(done(page)).toContainText('1 updated · 0 disabled');

  const files = await readFolder(page);
  expect(Object.keys(topLevel(files)).sort()).toEqual(['modmenu-11.0.2.jar', NEW].sort());
  const [folder] = backupFolders(files);
  expect(files[folder + OLD]).toBe(sha1(jars[OLD]));
});

test('overriding the current version to the target ends the migration and looks up again', async ({ page }) => {
  const { jars } = await mockModrinth(page, { scenario: 'multibranch' });
  await installFolder(page, jars);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(page.getByRole('button', { name: 'Current 2' })).toBeVisible({ timeout: 10_000 });
  await page.getByLabel('Target version').selectOption('1.21.4');
  await expect(page.getByRole('button', { name: 'Updates 1' })).toBeVisible({ timeout: 10_000 });

  // Not a migration any more: the older 1.21.4 build is no longer an update.
  await page.getByLabel('Current version').selectOption('1.21.4');
  await expect(page.getByRole('button', { name: 'Current 2' })).toBeVisible({ timeout: 10_000 });
  await expect(updateBar(page).getByRole('button', { name: 'Nothing to Update' })).toBeDisabled();
});

test('a migration with every update unchecked offers Disable 1 Mod and only disables', async ({ page }) => {
  const { jars } = await open(page);
  await page.getByLabel('Target version').selectOption('1.21.4');
  await expect(page.getByRole('button', { name: 'Not ported 1' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Update 3 Mods' })).toBeVisible({ timeout: 10_000 });
  for (const name of ['Sodium', 'Iris Shaders', 'Lithium']) await row(page, name).getByRole('checkbox').uncheck();

  const button = updateBar(page).getByRole('button', { name: 'Disable 1 Mod' });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(done(page)).toContainText('0 updated · 1 disabled');

  const files = await readFolder(page);
  expect(Object.keys(topLevel(files)).sort()).toEqual(Object.keys(jars).filter((j) => j !== CONTINUITY).sort());
  const [folder] = backupFolders(files);
  expect(files[folder + CONTINUITY]).toBe(sha1(jars[CONTINUITY]));
});

test('an empty plan shows a disabled Nothing to Update button', async ({ page }) => {
  await open(page);
  for (const name of ['Sodium', 'Iris Shaders', 'Lithium']) await row(page, name).getByRole('checkbox').uncheck();
  await expect(updateBar(page).getByRole('button', { name: 'Nothing to Update' })).toBeDisabled();
});

test('a denied folder permission asks for access instead of failing', async ({ page }) => {
  await page.addInitScript(() => {
    const answer = async () => (window as { __permission?: PermissionState }).__permission ?? 'denied';
    Object.assign(FileSystemHandle.prototype, { queryPermission: answer, requestPermission: answer });
  });
  await open(page);
  await page.getByRole('button', { name: 'Update 3 Mods' }).click();

  await expect(page.getByText('lattice needs permission to change files in this folder.')).toBeVisible();
  const grant = page.getByRole('button', { name: 'Grant Access' });
  await expect(grant).toBeVisible();
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review');
  await expect(page.getByRole('button', { name: 'Update 3 Mods' })).toBeEnabled();

  await page.evaluate(() => Object.assign(window, { __permission: 'granted' }));
  await grant.click();
  await expect(done(page)).toContainText('3 updated · 0 disabled');
  await expect(grant).toHaveCount(0);
});

test('a corrupt download fails that row, keeps the old jar, and Retry finishes it into the same backup', async ({ page }) => {
  const mock = await open(page, { scenario: 'basic', corruptDownload: SODIUM });
  await page.getByRole('button', { name: 'Update 3 Mods' }).click();
  await expect(done(page)).toContainText('2 updated · 0 disabled · 1 failed');
  const sodium = row(page, 'Sodium');
  await expect(sodium).toContainText('Failed');
  await expect(sodium).toHaveAttribute('data-progress', 'failed');
  let files = await readFolder(page);
  expect(files[SODIUM]).toBeDefined();
  expect(files['sodium-fabric-0.6.5.jar']).toBeUndefined();
  const [folder] = backupFolders(files);

  mock.setCorruptDownload();
  await sodium.getByRole('button', { name: 'Retry Sodium' }).click();
  await expect(sodium).toContainText('Updated');
  await expect(done(page)).toContainText('3 updated · 0 disabled');
  await expect(done(page)).not.toContainText('failed');

  files = await readFolder(page);
  expect(files[SODIUM]).toBeUndefined();
  expect(files['sodium-fabric-0.6.5.jar']).toBeDefined();
  expect([...backupFolders(files)]).toEqual([folder]);
  expect(Object.keys(backups(files)).sort()).toEqual([...OLD_JARS, 'manifest.json'].map((n) => folder + n).sort());
  const manifest = await readManifest(page, `${folder}manifest.json`);
  expect(manifest.changes.map((c) => c.old).sort()).toEqual([...OLD_JARS].sort());
});

test('after a reload the same folder offers Restore Previous Versions', async ({ page }) => {
  await open(page);
  const original = topLevel(await readFolder(page));
  await page.getByRole('button', { name: 'Update 3 Mods' }).click();
  await expect(done(page)).toContainText('3 updated · 0 disabled');

  await page.reload();
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  const restore = updateBar(page).getByRole('button', { name: 'Restore Previous Versions' });
  await expect(restore).toBeVisible({ timeout: 10_000 });
  await restore.click();
  await expect(page.getByRole('status').getByText('Restored 3 files from the last update.')).toBeVisible();
  await expect.poll(async () => topLevel(await readFolder(page))).toEqual(original);
});

test("Try Again after a failed update runs the update again, not the folder picker", async ({ page }) => {
  await page.addInitScript(() => {
    const proto = FileSystemDirectoryHandle.prototype;
    const entries = proto.entries;
    Object.assign(proto, {
      entries(this: FileSystemDirectoryHandle) {
        if ((window as { __unreadable?: boolean }).__unreadable) throw new DOMException('Unreadable', 'NotReadableError');
        return entries.call(this);
      },
    });
  });
  await open(page);
  const lookups: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith('https://api.modrinth.com/')) lookups.push(r.url());
  });

  await page.evaluate(() => Object.assign(window, { __unreadable: true }));
  await page.getByRole('button', { name: 'Update 3 Mods' }).click();
  const banner = page.getByRole('status').filter({
    hasText: "Couldn't update this folder. Check that it's still available and try again.",
  });
  await expect(banner).toBeVisible();
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review');

  await page.evaluate(() => Object.assign(window, { __unreadable: false }));
  await banner.getByRole('button', { name: 'Try Again' }).click();
  await expect(done(page)).toContainText('3 updated · 0 disabled');
  await expect(banner).toHaveCount(0);
  expect(lookups).toEqual([]);
});

test.describe('without the File System Access API', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
  });

  test('the update downloads as a zip with instructions and no Restore', async ({ page }) => {
    const { jars } = await mockModrinth(page, { scenario: 'basic' });
    await page.goto('/');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Drop .jar Files' }).click();
    await (await chooser).setFiles(
      Object.entries(jars).map(([name, bytes]) => ({ name, mimeType: 'application/java-archive', buffer: Buffer.from(bytes) })),
    );
    await expect(page.locator('[data-row]')).toHaveCount(7, { timeout: 10_000 });
    await expect(updateBar(page)).toContainText('Updated mods download as a .zip');
    await expect(updateBar(page)).not.toContainText('.lattice-backup');

    await page.getByRole('button', { name: 'Update 3 Mods' }).click();
    await expect(done(page)).toContainText('3 updated · 0 disabled');
    await expect(done(page)).toContainText('Replace your mods folder with the contents of this zip.');
    await expect(page.getByRole('button', { name: 'Restore Previous Versions' })).toHaveCount(0);
    await expect(row(page, 'Sodium').getByRole('button', { name: /Retry/ })).toHaveCount(0);

    const link = done(page).getByRole('link', { name: 'Download Updated Folder (.zip)' });
    await expect(link).toHaveAttribute('download', /^mods-updated-.+\.zip$/);
    await expect(link).toHaveAttribute('href', /^blob:/);
    const download = page.waitForEvent('download');
    await link.click();
    expect((await download).suggestedFilename()).toMatch(/^mods-updated-.+\.zip$/);
  });
});

test('a disabled jar is listed unselected, updates as disabled, and Restore brings it back', async ({ page }) => {
  const OLD = 'lithium-fabric-0.13.0.jar';
  const mock = await mockModrinth(page, { scenario: 'basic' });
  const jars = Object.fromEntries(Object.entries(mock.jars).map(([name, bytes]) => [name === OLD ? `${OLD}.disabled` : name, bytes]));
  await installFolder(page, jars);
  const start = await readFolder(page);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(7, { timeout: 10_000 });

  const lithium = row(page, 'Lithium');
  await expect(lithium).toContainText('Disabled');
  await expect(lithium).toContainText(`${OLD}.disabled`);
  await expect(lithium).toContainText('Update');
  await expect(lithium.getByRole('checkbox')).not.toBeChecked();
  await expect(updateBar(page).getByRole('button', { name: 'Update 2 Mods' })).toBeEnabled();

  await lithium.getByRole('checkbox').check();
  await updateBar(page).getByRole('button', { name: 'Update 3 Mods' }).click();
  await expect(done(page)).toContainText('3 updated · 0 disabled');

  const files = topLevel(await readFolder(page));
  expect(files['lithium-fabric-0.14.3.jar.disabled']).toBeDefined();
  expect(files['lithium-fabric-0.14.3.jar']).toBeUndefined();
  expect(files[`${OLD}.disabled`]).toBeUndefined();

  await done(page).getByRole('button', { name: 'Restore Previous Versions' }).click();
  await expect(page.getByRole('status').getByText('Restored 3 files from the last update.')).toBeVisible();
  await expect.poll(async () => readFolder(page)).toEqual(start);
});
