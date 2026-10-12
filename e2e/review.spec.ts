import { expect, test, type Page } from '@playwright/test';
import type { ScenarioName } from './support/scenarios.ts';
import { mockModrinth } from './support/mocks.ts';
import { installFolder } from './support/opfs.ts';

async function open(page: Page, scenario: ScenarioName, path = '/') {
  const { jars } = await mockModrinth(page, { scenario });
  await installFolder(page, jars);
  await page.goto(path);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
}

const row = (page: Page, name: string) => page.locator('[data-row]').filter({ hasText: name });

test('the grid collapses into a strip with a bar per jar and a count on every tab', async ({ page }) => {
  await open(page, 'basic');
  await expect(page.locator('[data-block]')).toHaveCount(7);
  const strip = page.getByTestId('summary-strip');
  await expect(strip).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-block]')).toHaveCount(0);
  const bars = strip.locator('[data-bar]');
  await expect(bars).toHaveCount(7);
  expect((await bars.first().boundingBox())?.width).toBe(6);
  for (const name of ['All 7', 'Updates 3', 'Not ported 0', 'Current 3', 'Unknown 1']) {
    await expect(strip.getByRole('button', { name })).toBeVisible();
  }
});

test('tabs filter the list and sync to ?tab=', async ({ page }) => {
  await open(page, 'basic');
  await expect(page.locator('[data-row]')).toHaveCount(7, { timeout: 10_000 });
  await page.getByRole('button', { name: 'Updates 3' }).click();
  await expect(page).toHaveURL(/\?tab=updates$/);
  await expect(page.locator('[data-row]')).toHaveCount(3);
  await page.getByRole('button', { name: 'All 7' }).click();
  expect(new URL(page.url()).search).toBe('');
});

test('loading ?tab=updates opens on that tab', async ({ page }) => {
  await open(page, 'basic', '/?tab=updates');
  await expect(page.locator('[data-row]')).toHaveCount(3, { timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Updates 3' })).toHaveAttribute('aria-pressed', 'true');
});

test('an update row shows checkbox, icon, versions, source, status and changelog', async ({ page }) => {
  await open(page, 'basic');
  const sodium = row(page, 'Sodium');
  await expect(sodium).toBeVisible({ timeout: 10_000 });
  await expect(sodium.getByRole('checkbox', { name: /Sodium/ })).toBeChecked();
  const icon = sodium.locator('img');
  await expect(icon).toHaveAttribute('width', '22');
  await expect(icon).toHaveAttribute('height', '22');
  await expect(icon).toHaveAttribute('loading', 'lazy');
  await expect(sodium.locator('[translate="no"]').first()).toHaveText('Sodium');
  const ver = sodium.getByTestId('versions');
  await expect(ver).toHaveText('0.6.0 → 0.6.5');
  expect(await ver.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Geist Mono');
  await expect(sodium).toContainText('Modrinth');
  await expect(sodium).toContainText('Update');
  const link = sodium.getByRole('link', { name: /Changelog/ });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noreferrer');
  await expect(link).toHaveAttribute('href', /.+/);
});

test('missing dependencies, letter tiles and unknown rows', async ({ page }) => {
  await open(page, 'basic');
  await expect(row(page, 'Iris Shaders')).toContainText('Requires Fabric API', { timeout: 10_000 });
  await expect(row(page, 'Cloth Config API').locator('img')).toHaveCount(0);
  await expect(row(page, 'Cloth Config API').getByTestId('tile')).toHaveText('C');
  const unknown = row(page, 'My Private Mod');
  await expect(unknown.getByRole('checkbox')).toBeDisabled();
  await expect(unknown).toContainText('Unknown');
  await expect(row(page, 'Mod Menu').getByRole('checkbox')).toBeDisabled();
});

test('beta builds get a badge and duplicates can pick one to keep', async ({ page }) => {
  await open(page, 'variety');
  await expect(page.locator('[data-row]').first()).toBeVisible({ timeout: 10_000 });
  await page.getByLabel('Include Beta and Alpha').check();
  await expect(row(page, 'Entity Culling').getByText('Beta', { exact: true })).toBeVisible({ timeout: 15_000 });
  const dupes = page.locator('[data-row]').filter({ hasText: 'Mod Menu' });
  await expect(dupes).toHaveCount(2);
  await expect(dupes.getByText('Duplicate', { exact: true })).toHaveCount(2);
  await expect(page.getByTestId('disable-note')).toHaveCount(0);
  const first = page.locator('[data-row]').filter({ hasText: 'modmenu-11.0.2.jar' });
  const second = page.locator('[data-row]').filter({ hasText: 'modmenu-11.0.2 (1).jar' });
  await expect(first).toHaveCount(1);
  await expect(second).toHaveCount(1);
  await second.getByRole('button', { name: 'Keep This One: modmenu-11.0.2 (1).jar', exact: true }).click();
  await expect(page.getByTestId('disable-note')).toHaveText('1 mod will be disabled');
  await expect(second.getByRole('button', { name: /^Keep This One: / })).toHaveAttribute('aria-pressed', 'true');
  await expect(first.getByRole('button', { name: /^Keep This One: / })).toHaveAttribute('aria-pressed', 'false');
  await expect(first).toContainText('Will be disabled');
  await expect(second).not.toContainText('Will be disabled');
});

test('a long name truncates and nothing overflows at 375 px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await open(page, 'basic');
  await expect(page.locator('[data-row]').first()).toBeVisible({ timeout: 10_000 });
  const name = row(page, 'My Private Mod').locator('[translate="no"]').first();
  expect(await name.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('the list appears after a short wait with no row stagger', async ({ page }) => {
    await open(page, 'basic');
    await expect(page.locator('[data-row]')).toHaveCount(7, { timeout: 10_000 });
    const delays = await page.locator('[data-row]').evaluateAll((els) => els.map((el) => getComputedStyle(el).animationDelay));
    expect(new Set(delays)).toEqual(new Set(['0s']));
  });
});
