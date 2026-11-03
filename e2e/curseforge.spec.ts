import { expect, test, type Page } from '@playwright/test';
import { mockCurseForge, mockModrinth, type CurseForgeOptions } from './support/mocks.ts';
import { installFolder, readFolder } from './support/opfs.ts';
import { done, row, sha1, topLevel, updateBar } from './support/helpers.ts';
import { catalog } from './support/scenarios.ts';

const CF_ONLY_OLD = 'cf-only-mod-1.0.0.jar';
const CF_ONLY_NEW = 'cf-only-mod-1.1.0.jar';
const SODIUM_OLD = 'sodium-fabric-0.6.0+mc1.21.1.jar';

/** Mocks both APIs (CurseForge last, so it overrides the status route), picks the folder, waits for 4 rows. */
async function openCurseForge(page: Page, cf: CurseForgeOptions, timeout = 10_000) {
  const mock = await mockModrinth(page, { scenario: 'curseforge' });
  await mockCurseForge(page, cf);
  await installFolder(page, mock.jars);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(4, { timeout });
  return mock;
}

test('a mod only CurseForge knows is identified and labelled CurseForge', async ({ page }) => {
  await openCurseForge(page, { enabled: true });
  const only = row(page, 'CF Only Mod');
  await expect(only).toContainText('CurseForge');
  await expect(only).toContainText('Update');
  await expect(only.getByTestId('versions')).toHaveText('CF Only Mod 1.0.0 → CF Only Mod 1.1.0');
  await expect(only.getByRole('checkbox')).toBeEnabled();
  await expect(row(page, 'Sodium')).toContainText('Modrinth');
  await expect(page.getByText('CurseForge unavailable')).toHaveCount(0);
});

test('a mod whose author disallows distribution links to CurseForge instead of updating', async ({ page }) => {
  await openCurseForge(page, { enabled: true });
  const locked = row(page, 'CF Locked Mod');
  await expect(locked).toContainText('CurseForge');
  await expect(locked.getByRole('checkbox')).toBeDisabled();
  const link = locked.getByRole('link', { name: /Open on CurseForge/ });
  await expect(link).toHaveAttribute('href', 'https://www.curseforge.com/minecraft/mc-mods/cf-locked-mod');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noreferrer/);
  await expect(row(page, 'CF Only Mod').getByRole('link', { name: /Open on CurseForge/ })).toHaveCount(0);
});

test('with CurseForge disabled, its mods are unknown and only the status route is called', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/cf/')) calls.push(new URL(r.url()).pathname); });
  await openCurseForge(page, { enabled: false });
  await expect(row(page, 'CF Only Mod')).toContainText('Unknown');
  await expect(page.getByText('CurseForge unavailable')).toHaveCount(0);
  expect(new Set(calls)).toEqual(new Set(['/api/cf/status']));
});

test('when CurseForge fails, a banner shows and Modrinth rows still work', async ({ page }) => {
  // A 502 is retried after 2, 4 and 8 s before CurseForge counts as down.
  test.setTimeout(60_000);
  await openCurseForge(page, { enabled: true, failFingerprints: true }, 30_000);
  await expect(page.getByText('CurseForge unavailable, showing Modrinth only.')).toBeVisible();
  await expect(row(page, 'Sodium')).toContainText('Update');
  await expect(row(page, 'Sodium').getByRole('checkbox')).toBeEnabled();
  await expect(row(page, 'CF Only Mod')).toContainText('Unknown');
});

test('updates a CurseForge mod through /api/cf/download', async ({ page }) => {
  const mock = await openCurseForge(page, { enabled: true });
  const downloads: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/cf/download')) downloads.push(new URL(r.url()).search); });

  await updateBar(page).getByRole('button', { name: 'Update 2 Mods' }).click();
  await expect(done(page)).toContainText('2 updated · 0 disabled');
  expect(downloads).toEqual(['?fileId=9102']);

  const files = topLevel(await readFolder(page));
  const untouched = Object.keys(mock.jars).filter((j) => j !== CF_ONLY_OLD && j !== SODIUM_OLD);
  expect(Object.keys(files).sort()).toEqual([...untouched, CF_ONLY_NEW, 'sodium-fabric-0.6.5.jar'].sort());
  expect(files[CF_ONLY_NEW]).toBe(sha1(catalog().cf.bytes.get(9102)!));
});
