// Records live, read-only Modrinth responses as test fixtures.
// Run once: npx tsx scripts/record-modrinth.ts
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const API = 'https://api.modrinth.com/v2';
const OUT = join(import.meta.dirname, '..', 'tests', 'fixtures', 'api', 'modrinth');
const HEADERS = { 'User-Agent': 'modsync-fixture-recorder/1.0', 'Content-Type': 'application/json' };
const SLUGS = ['sodium', 'lithium', 'fabric-api', 'iris', 'modmenu'];

interface VersionFile { hashes: { sha1: string }; primary: boolean }
interface Version {
  files: VersionFile[];
  project_id: string;
  dependencies: { project_id: string | null; dependency_type: string }[];
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(API + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  return (await res.json()) as T;
}

async function save(name: string, data: unknown): Promise<void> {
  await writeFile(join(OUT, name), JSON.stringify(data, null, 2) + '\n');
  console.log('wrote', name);
}

await mkdir(OUT, { recursive: true });

const hashes: Record<string, string> = {};
for (const slug of SLUGS) {
  const q = `loaders=${encodeURIComponent('["fabric"]')}&game_versions=${encodeURIComponent('["1.21.1"]')}`;
  const versions = await api<Version[]>(`/project/${slug}/version?${q}`);
  const oldest = versions[versions.length - 1]; // list is newest-first
  if (!oldest) throw new Error(`no versions for ${slug}`);
  const file = oldest.files.find((f) => f.primary) ?? oldest.files[0];
  hashes[slug] = file.hashes.sha1;
}
await save('hashes.json', hashes);

const list = Object.values(hashes);
const versionFiles = await api<Record<string, Version>>('/version_files', { hashes: list, algorithm: 'sha1' });
await save('version_files.json', versionFiles);

const projectIds = [...new Set(Object.values(versionFiles).map((v) => v.project_id))];
await save('projects.json', await api(`/projects?ids=${encodeURIComponent(JSON.stringify(projectIds))}`));

const updates = await api<Record<string, Version>>('/version_files/update', {
  hashes: list,
  algorithm: 'sha1',
  loaders: ['fabric'],
  game_versions: ['1.21.4'],
  version_types: ['release'],
});
await save('update_1.21.4_release.json', updates);

const depIds = new Set<string>();
for (const v of Object.values(updates)) {
  for (const d of v.dependencies) if (d.dependency_type === 'required' && d.project_id) depIds.add(d.project_id);
}
await save('deps_projects.json', await api(`/projects?ids=${encodeURIComponent(JSON.stringify([...depIds]))}`));
await save('game_versions.json', await api('/tag/game_version'));
