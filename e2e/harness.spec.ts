import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { mockModrinth } from './support/mocks.ts';
import { installFolder, readFolder } from './support/opfs.ts';

// Checks the e2e harness itself, so later specs can trust it.

const sha1 = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest('hex');
const sha1s = (jars: Record<string, Uint8Array>) =>
  Object.fromEntries(Object.entries(jars).map(([name, bytes]) => [name, sha1(bytes)]));

async function post(page: Page, path: string, body: unknown): Promise<Record<string, { version_number: string; version_type: string }>> {
  return page.evaluate(async ({ path, body }) => {
    const res = await fetch(`https://api.modrinth.com/v2${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return res.json();
  }, { path, body });
}

const lookup = (hashes: string[], game: string, types = ['release'], loaders = ['fabric']) =>
  ({ hashes, algorithm: 'sha1', loaders, game_versions: [game], version_types: types });

test('installFolder writes the jars, the picker returns them, and they survive a reload', async ({ page }) => {
  const { jars } = await mockModrinth(page, { scenario: 'basic' });
  expect(Object.keys(jars)).toHaveLength(7);
  await installFolder(page, jars);
  expect(await readFolder(page)).toEqual(sha1s(jars));

  await page.reload();
  expect(await readFolder(page)).toEqual(sha1s(jars));
  const names = await page.evaluate(async () => {
    const dir = await window.showDirectoryPicker();
    const out: string[] = [];
    for await (const name of dir.keys()) out.push(name);
    return [dir.name, out.length];
  });
  expect(names).toEqual(['mods', 7]);
});

test('installFolder replaces a previous folder; readFolder lists subfolders', async ({ page }) => {
  await installFolder(page, { 'a.jar': new Uint8Array([1]) });
  await page.evaluate(async () => {
    const dir = await window.showDirectoryPicker();
    const sub = await dir.getDirectoryHandle('.modsync-backup', { create: true });
    const w = await (await sub.getFileHandle('old.jar', { create: true })).createWritable();
    await w.write(new Uint8Array([2]));
    await w.close();
  });
  expect(Object.keys(await readFolder(page)).sort()).toEqual(['.modsync-backup/old.jar', 'a.jar']);

  await installFolder(page, { 'b.jar': new Uint8Array([3]) });
  expect(await readFolder(page)).toEqual({ 'b.jar': sha1(new Uint8Array([3])) });
});

test('basic: lookups answer per target version', async ({ page }) => {
  const { jars } = await mockModrinth(page, { scenario: 'basic' });
  await page.goto('/');
  const hashes = Object.values(sha1s(jars));

  const identified = await post(page, '/version_files', { hashes, algorithm: 'sha1' });
  expect(Object.keys(identified)).toHaveLength(6);

  const at1211 = await post(page, '/version_files/update', lookup(hashes, '1.21.1'));
  const changed = hashes.filter((h) => at1211[h] && at1211[h].version_number !== identified[h].version_number);
  expect(Object.keys(at1211)).toHaveLength(6);
  expect(changed.map((h) => `${identified[h].version_number} → ${at1211[h].version_number}`).sort())
    .toEqual(['0.13.0 → 0.14.3', '0.6.0 → 0.6.5', '1.8.1 → 1.8.8']);

  const at1214 = await post(page, '/version_files/update', lookup(hashes, '1.21.4'));
  expect(Object.keys(at1214)).toHaveLength(5);
  const continuity = sha1(jars['continuity-3.0.0+1.21.jar']);
  expect(at1211[continuity].version_number).toBe('3.0.0');
  expect(at1214[continuity]).toBeUndefined();

  const projects = await page.evaluate(async () =>
    (await fetch(`https://api.modrinth.com/v2/projects?ids=${encodeURIComponent('["P-fabric-api"]')}`)).json());
  expect(projects).toEqual([expect.objectContaining({ title: 'Fabric API' })]);

  const tags = await page.evaluate(async () => (await fetch('https://api.modrinth.com/v2/tag/game_version')).json());
  expect(tags.map((t: { version: string }) => t.version)).toEqual(expect.arrayContaining(['1.21.4', '1.21.1', '1.21']));
  expect(tags.some((t: { version_type: string }) => t.version_type === 'snapshot')).toBe(true);

  const cf = await page.evaluate(async () => (await fetch('/api/cf/status')).json());
  expect(cf).toEqual({ enabled: false });
});

test('variety: duplicates share a hash, and the beta build needs the beta channel', async ({ page }) => {
  const { jars } = await mockModrinth(page, { scenario: 'variety' });
  await page.goto('/');
  expect(Object.keys(jars)).toHaveLength(10);
  expect(sha1(jars['modmenu-11.0.2.jar'])).toBe(sha1(jars['modmenu-11.0.2 (1).jar']));

  const culling = sha1(jars['entityculling-fabric-1.7.0-mc1.21.1.jar']);
  const release = await post(page, '/version_files/update', lookup([culling], '1.21.1'));
  expect(release[culling].version_number).toBe('1.7.0');
  const all = await post(page, '/version_files/update', lookup([culling], '1.21.1', ['release', 'beta', 'alpha']));
  expect(all[culling]).toMatchObject({ version_number: '1.7.1-beta.1', version_type: 'beta' });

  const jei = sha1(jars['jei-1.20.1-forge-15.3.0.4.jar']);
  expect(await post(page, '/version_files/update', lookup([jei], '1.21.1'))).toEqual({});
  expect(Object.keys(await post(page, '/version_files/update', lookup([jei], '1.20.1', ['release'], ['forge'])))).toEqual([jei]);
});

test('downloads match their sha512 unless corrupted, and corruption can be cleared', async ({ page }) => {
  const mock = await mockModrinth(page, { scenario: 'basic', corruptDownload: 'sodium-fabric-0.6.0+mc1.21.1.jar' });
  await page.goto('/');
  const hashes = Object.values(sha1s(mock.jars));
  const latest = await post(page, '/version_files/update', lookup(hashes, '1.21.1')) as unknown as
    Record<string, { version_number: string; files: { url: string; size: number; hashes: { sha512: string } }[] }>;

  const check = (url: string) => page.evaluate(async (url) => {
    const bytes = await (await fetch(url)).arrayBuffer();
    const hex = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-512', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
    return { size: bytes.byteLength, sha512: hex };
  }, url);

  const files = Object.fromEntries(Object.values(latest).map((v) => [v.version_number, v.files[0]]));
  for (const version of ['1.8.8', '0.14.3']) {
    const f = files[version];
    expect(await check(f.url)).toEqual({ size: f.size, sha512: f.hashes.sha512 });
  }
  const sodium = files['0.6.5'];
  const corrupted = await check(sodium.url);
  expect(corrupted.size).toBe(sodium.size);
  expect(corrupted.sha512).not.toBe(sodium.hashes.sha512);

  mock.setCorruptDownload();
  expect(await check(sodium.url)).toEqual({ size: sodium.size, sha512: sodium.hashes.sha512 });
});
