import { expect, test, type Page } from '@playwright/test';
import { mockModrinth } from './support/mocks.ts';
import { installFolder } from './support/opfs.ts';

async function scan(page: Page) {
  const { jars } = await mockModrinth(page, { scenario: 'basic' });
  await installFolder(page, jars);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review');
}

test('the grid shows one block per jar, a Silkscreen counter and a polite status line', async ({ page }) => {
  await scan(page);
  await expect(page.locator('[data-block]')).toHaveCount(7);
  const count = page.getByTestId('scan-count');
  await expect(count).toHaveText('SCANNED 7/7');
  expect(await count.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Silkscreen');
  const status = page.getByTestId('scan-status');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toContainText('updates');
  for (const block of await page.locator('[data-block]').all()) {
    await expect(block).toHaveAttribute('data-status', /^(up|np|ok|unk)$/);
  }
});

test('changing the target version shows the lookup in the status line', async ({ page }) => {
  await scan(page);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  await page.route('https://api.modrinth.com/**/version_files/update', async (route) => {
    await gate;
    await route.fallback();
  });
  await page.getByLabel('Target version').selectOption('1.21.4');
  await expect(page.getByTestId('scan-status')).toHaveText('Looking up 7 mods…');
  release();
  await expect(page.locator('[data-phase]')).toHaveAttribute('data-phase', 'review');
  await expect(page.getByTestId('scan-status')).toContainText('updates');
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('the sweep layer does not animate', async ({ page }) => {
    await scan(page);
    const name = await page.locator('[data-layer="sweep"]').first().evaluate((el) => getComputedStyle(el).animationName);
    expect(name).toBe('none');
  });
});
