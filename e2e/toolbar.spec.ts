import { expect, test, type Page } from '@playwright/test';
import { mockModrinth } from './support/mocks.ts';
import { installFolder } from './support/opfs.ts';

interface UpdateBody { game_versions: string[]; version_types: string[]; loaders: string[] }

async function open(page: Page, scenario: 'basic' | 'variety') {
  const { jars } = await mockModrinth(page, { scenario });
  const bodies: UpdateBody[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/version_files/update')) bodies.push(r.postDataJSON() as UpdateBody);
  });
  await installFolder(page, jars);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review');
  return bodies;
}

test('the toolbar shows the folder, loader, versions and toggles after a scan', async ({ page }) => {
  await open(page, 'basic');
  const folder = page.getByText('mods', { exact: true });
  await expect(folder).toBeVisible();
  await expect(folder).toHaveAttribute('translate', 'no');
  expect(await folder.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Geist Mono');
  await expect(page.getByLabel('Loader')).toHaveValue('fabric');
  await expect(page.getByLabel('Current version')).toHaveValue('1.21.1');
  await expect(page.getByLabel('Current version')).toBeEnabled();
  await expect(page.getByLabel('Target version')).toHaveValue('1.21.1');
  await expect(page.getByLabel('Show Snapshots')).not.toBeChecked();
  await expect(page.getByText('Mixed Folder')).toHaveCount(0);
});

test('choosing a target version looks the mods up again', async ({ page }) => {
  const bodies = await open(page, 'basic');
  await page.getByLabel('Target version').selectOption('1.21.4');
  await expect.poll(() => bodies.at(-1)?.game_versions).toEqual(['1.21.4']);
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review');
  await expect(page.getByLabel('Target version')).toHaveValue('1.21.4');
});

test('Include Beta and Alpha looks up all three channels', async ({ page }) => {
  const bodies = await open(page, 'basic');
  expect(bodies.at(-1)?.version_types).toHaveLength(1);
  await page.getByLabel('Include Beta and Alpha').check();
  await expect.poll(() => bodies.at(-1)?.version_types.length).toBe(3);
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review');
});

test('Show Snapshots adds snapshot versions to the menus', async ({ page }) => {
  await open(page, 'basic');
  const target = page.getByLabel('Target version');
  await expect(target.locator('option[value="24w46a"]')).toHaveCount(0);
  await page.getByLabel('Show Snapshots').check();
  await expect(target.locator('option[value="24w46a"]')).toHaveCount(1);
});

test('variety is flagged as a mixed folder', async ({ page }) => {
  await open(page, 'variety');
  await expect(page.getByText('Mixed Folder')).toHaveAttribute(
    'title',
    'Fewer than 80% of mods agree on the loader or Minecraft version. Check both menus.',
  );
});

test('the toolbar wraps without horizontal scroll at 375 px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page, 'variety');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
