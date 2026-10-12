import { createHash } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { mockModrinth, type MockOptions, type ModrinthMock } from './mocks.ts';
import { installFolder } from './opfs.ts';

export const BACKUP = /^\.lattice-backup\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\//;

/** Mocks Modrinth, installs the scenario's folder, picks it and waits for the 7 scanned rows. */
export async function open(page: Page, opts: MockOptions = { scenario: 'basic' }): Promise<ModrinthMock> {
  const mock = await mockModrinth(page, opts);
  await installFolder(page, mock.jars);
  await page.getByRole('button', { name: 'Choose Mods Folder' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(7, { timeout: 10_000 });
  return mock;
}

export const row = (page: Page, name: string) => page.locator('[data-row]').filter({ hasText: name });
export const bar = (page: Page, jar: string) => page.locator(`[data-bar="${jar}"]`);
export const updateBar = (page: Page) => page.getByTestId('update-bar');
export const done = (page: Page) => page.getByTestId('done');
export const sha1 = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest('hex');

/** Top-level files only (path → SHA-1). */
export function topLevel(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => !path.includes('/')));
}

/** Backup files (`.lattice-backup/<ts>/name` → SHA-1). */
export function backups(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => BACKUP.test(path)));
}

export function backupFolders(files: Record<string, string>): Set<string> {
  return new Set(Object.keys(backups(files)).map((path) => path.match(BACKUP)![0]));
}
