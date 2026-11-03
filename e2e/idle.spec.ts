import { expect, test } from '@playwright/test';
import { mockModrinth } from './support/mocks.ts';
import { installFolder } from './support/opfs.ts';

test('idle screen shows the heading, both pickers and the privacy line', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Update your Minecraft mods' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose Mods Folder' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Drop .jar Files' })).toBeVisible();
  await expect(page.getByText('Your jars never leave this computer. Only file fingerprints are sent.')).toBeVisible();
});

test('an empty folder explains itself and keeps the picker available', async ({ page }) => {
  await installFolder(page, {});
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(
    page.getByText('No .jar files in this folder. Choose the mods folder inside your Minecraft instance.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose Mods Folder' })).toBeEnabled();
});

test('a browser without Web Workers gets the unsupported page', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { Worker?: unknown }).Worker;
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: "This browser isn't supported" })).toBeVisible();
  await expect(page.getByText('Use a current version of Chrome, Edge, Firefox or Safari.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose Mods Folder' })).toHaveCount(0);
});

test('no horizontal scroll at 375 px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Update your Minecraft mods' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('a failed lookup shows an error banner whose Try Again picks the folder again', async ({ page }) => {
  // A 500 is retried after 2, 4 and 8 s before the lookup fails.
  test.setTimeout(60_000);
  const { jars } = await mockModrinth(page, { scenario: 'basic' });
  await page.route('https://api.modrinth.com/v2/version_files', (route) => route.fulfill({ status: 500 }));
  await installFolder(page, jars);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  const banner = page.getByRole('status').filter({ hasText: "Couldn't reach Modrinth. Check your connection and try again." });
  await expect(banner).toBeVisible({ timeout: 30_000 });

  const picked = page.waitForRequest('https://api.modrinth.com/v2/version_files');
  await banner.getByRole('button', { name: 'Try Again' }).click();
  await picked;
});

test.describe('without the File System Access API', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
    await page.goto('/');
  });

  test('Choose Mods Folder opens a directory input', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
    const input = (await chooser).element();
    expect(await input.evaluate((el) => (el as HTMLInputElement).webkitdirectory)).toBe(true);
  });

  test('Drop .jar Files opens a multi-file .jar input; picking no jars reports an empty folder', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Drop .jar Files' }).click();
    const fc = await chooser;
    expect(fc.isMultiple()).toBe(true);
    expect(await fc.element().getAttribute('accept')).toBe('.jar');
    await fc.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
    await expect(
      page.getByText('No .jar files in this folder. Choose the mods folder inside your Minecraft instance.'),
    ).toBeVisible();
  });
});
