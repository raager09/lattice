import { fetchJson } from '../net/http.ts';
import type {
  BuildRef, Dependency, GameVersion, Identified, JarId, Loader, ModSource, ProjectInfo, ScannedJar, Target,
} from './types.ts';

export const MODRINTH_API = 'https://api.modrinth.com/v2';

const PROJECT_CHUNK = 100;

interface MrFile { hashes: { sha1?: string; sha512: string }; url: string; filename: string; primary: boolean; size: number }
interface MrDependency { project_id: string | null; dependency_type: string }
interface MrVersion {
  id: string; project_id: string; version_number: string; version_type: 'release' | 'beta' | 'alpha';
  date_published: string; game_versions: string[]; files: MrFile[]; dependencies: MrDependency[];
}
interface MrProject { id: string; slug: string; title: string; icon_url: string | null }
interface MrGameVersion { version: string; version_type: GameVersion['type']; date: string; major: boolean }

type FetchOpts = { fetch?: typeof fetch };

export function modrinthLoaders(loader: Loader): string[] {
  return loader === 'quilt' ? ['quilt', 'fabric'] : [loader];
}

export async function fetchGameVersions(opts: FetchOpts = {}): Promise<GameVersion[]> {
  const raw = await fetchJson<MrGameVersion[]>(`${MODRINTH_API}/tag/game_version`, undefined, opts);
  return raw.map((v) => ({ version: v.version, type: v.version_type, date: v.date, major: v.major }));
}

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function toProject(p: MrProject): ProjectInfo {
  return {
    source: 'modrinth', id: p.id, slug: p.slug, title: p.title, iconUrl: p.icon_url,
    pageUrl: `https://modrinth.com/mod/${p.slug}`,
  };
}

function toBuild(v: MrVersion, pageUrl: string, requires: Dependency[]): BuildRef {
  const file = v.files.find((f) => f.primary) ?? v.files[0];
  return {
    source: 'modrinth', id: v.id, versionNumber: v.version_number, fileName: file.filename,
    downloadUrl: file.url, size: file.size, hash: { algo: 'sha512', value: file.hashes.sha512 },
    gameVersions: v.game_versions, releaseType: v.version_type, published: v.date_published,
    changelogUrl: `${pageUrl}/version/${v.id}`, requires,
  };
}

function groupByHash(entries: Iterable<[JarId, string]>): Map<string, JarId[]> {
  const byHash = new Map<string, JarId[]>();
  for (const [jarId, hash] of entries) {
    const ids = byHash.get(hash);
    if (ids) ids.push(jarId);
    else byHash.set(hash, [jarId]);
  }
  return byHash;
}

export function createModrinthSource(opts: FetchOpts = {}): ModSource {
  // JarId -> sha1, remembered by identify() so latest() can query by hash.
  const sha1ByJar = new Map<JarId, string>();

  async function fetchProjects(ids: string[]): Promise<Map<string, MrProject>> {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += PROJECT_CHUNK) chunks.push(ids.slice(i, i + PROJECT_CHUNK));
    const results = await Promise.all(chunks.map((chunk) =>
      fetchJson<MrProject[]>(
        `${MODRINTH_API}/projects?ids=${encodeURIComponent(JSON.stringify(chunk))}`, undefined, opts)));
    return new Map(results.flat().map((p) => [p.id, p]));
  }

  return {
    id: 'modrinth',

    async identify(jars: ScannedJar[]) {
      const entries: [JarId, string][] = [];
      for (const jar of jars) {
        if (!jar.sha1) continue;
        const hash = jar.sha1.toLowerCase();
        sha1ByJar.set(jar.id, hash);
        entries.push([jar.id, hash]);
      }
      const jarsByHash = groupByHash(entries);
      const result = new Map<JarId, Identified>();
      if (jarsByHash.size === 0) return result;

      const versions = await fetchJson<Record<string, MrVersion>>(
        `${MODRINTH_API}/version_files`, post({ hashes: [...jarsByHash.keys()], algorithm: 'sha1' }), opts);
      const projects = await fetchProjects([...new Set(Object.values(versions).map((v) => v.project_id))]);

      for (const [hash, version] of Object.entries(versions)) {
        const mr = projects.get(version.project_id);
        if (!mr) continue;
        const project = toProject(mr);
        for (const jarId of jarsByHash.get(hash.toLowerCase()) ?? []) {
          result.set(jarId, { project, current: toBuild(version, project.pageUrl, []) });
        }
      }
      return result;
    },

    async latest(identified: Map<JarId, Identified>, target: Target) {
      const result = new Map<JarId, BuildRef | null>();
      const entries: [JarId, string][] = [];
      for (const jarId of identified.keys()) {
        result.set(jarId, null);
        const hash = sha1ByJar.get(jarId);
        if (hash) entries.push([jarId, hash]);
      }
      const jarsByHash = groupByHash(entries);
      if (jarsByHash.size === 0) return result;

      const versions = await fetchJson<Record<string, MrVersion>>(
        `${MODRINTH_API}/version_files/update`,
        post({
          hashes: [...jarsByHash.keys()], algorithm: 'sha1',
          loaders: modrinthLoaders(target.loader), game_versions: [target.minecraft],
          version_types: target.channel === 'all' ? ['release', 'beta', 'alpha'] : ['release'],
        }),
        opts);

      const requiredOf = (v: MrVersion) =>
        v.dependencies.filter((d) => d.dependency_type === 'required' && d.project_id !== null)
          .map((d) => d.project_id as string);

      const names = new Map<string, { slug: string; title: string }>();
      for (const { project } of identified.values()) names.set(project.id, project);
      const missing = new Set(Object.values(versions).flatMap(requiredOf).filter((id) => !names.has(id)));
      if (missing.size > 0) {
        for (const p of (await fetchProjects([...missing])).values()) names.set(p.id, p);
      }

      for (const [hash, version] of Object.entries(versions)) {
        const requires: Dependency[] = requiredOf(version).map((projectId) => ({
          projectId, slug: names.get(projectId)?.slug ?? '', title: names.get(projectId)?.title ?? projectId,
        }));
        for (const jarId of jarsByHash.get(hash.toLowerCase()) ?? []) {
          const project = identified.get(jarId)!.project;
          result.set(jarId, toBuild(version, project.pageUrl, requires));
        }
      }
      return result;
    },
  };
}
