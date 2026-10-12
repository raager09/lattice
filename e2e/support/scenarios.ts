import { createHash } from 'node:crypto';
import { makeJar } from '../../tests/fixtures/jars.ts';

/**
 * The single source of truth for e2e scenario data: a small fake Modrinth catalog and the mods
 * folders built from it. Later specs rely on the exact counts below; extend, don't reshape.
 *
 * `basic` (7 jars, Fabric 1.21.1):
 *   at 1.21.1 → Updates 3 (sodium 0.6.0 → 0.6.5, iris 1.8.1 → 1.8.8 requiring Fabric API,
 *               lithium 0.13.0 → 0.14.3), Current 3 (continuity, modmenu, cloth-config), Unknown 1
 *   at 1.21.4 → continuity has no build: Not ported 1, Current 2, Updates 3, Unknown 1
 * `variety` (7 Fabric + 3 Forge 1.20.1 jars: loader and version both mixed): sodium and lithium
 *   updates, two byte-identical copies of modmenu (Duplicate), entityculling whose only newer
 *   build is a beta, cloth-config, an unknown jar, and jei/create/journeymap for Forge.
 */
export type ScenarioName = 'basic' | 'variety';

type McLoader = 'fabric' | 'forge';
type VersionType = 'release' | 'beta' | 'alpha';

interface BuildDef {
  version: string;
  fileName: string;
  gameVersions: string[];
  published: string;
  type?: VersionType;
  /** Slugs of required projects. */
  requires?: string[];
}

interface ProjectDef {
  slug: string;
  title: string;
  loader: McLoader;
  icon: boolean;
  builds: BuildDef[];
}

const PROJECTS: ProjectDef[] = [
  {
    slug: 'sodium', title: 'Sodium', loader: 'fabric', icon: true,
    builds: [
      { version: '0.6.0', fileName: 'sodium-fabric-0.6.0+mc1.21.1.jar', gameVersions: ['1.21.1'], published: '2024-08-10T12:00:00Z' },
      { version: '0.6.5', fileName: 'sodium-fabric-0.6.5.jar', gameVersions: ['1.21.1', '1.21.4'], published: '2024-12-05T12:00:00Z' },
    ],
  },
  {
    slug: 'iris', title: 'Iris Shaders', loader: 'fabric', icon: true,
    builds: [
      { version: '1.8.1', fileName: 'iris-fabric-1.8.1+mc1.21.1.jar', gameVersions: ['1.21.1'], published: '2024-08-20T12:00:00Z' },
      {
        version: '1.8.8', fileName: 'iris-fabric-1.8.8+mc1.21.1.jar', gameVersions: ['1.21.1', '1.21.4'],
        published: '2024-12-10T12:00:00Z', requires: ['fabric-api'],
      },
    ],
  },
  {
    slug: 'lithium', title: 'Lithium', loader: 'fabric', icon: true,
    builds: [
      { version: '0.13.0', fileName: 'lithium-fabric-0.13.0.jar', gameVersions: ['1.21.1'], published: '2024-08-05T12:00:00Z' },
      { version: '0.14.3', fileName: 'lithium-fabric-0.14.3.jar', gameVersions: ['1.21.1', '1.21.4'], published: '2024-12-01T12:00:00Z' },
    ],
  },
  {
    // Not ported: no build for 1.21.4.
    slug: 'continuity', title: 'Continuity', loader: 'fabric', icon: true,
    builds: [
      { version: '3.0.0', fileName: 'continuity-3.0.0+1.21.jar', gameVersions: ['1.21', '1.21.1'], published: '2024-07-01T12:00:00Z' },
    ],
  },
  {
    slug: 'modmenu', title: 'Mod Menu', loader: 'fabric', icon: true,
    builds: [
      { version: '11.0.2', fileName: 'modmenu-11.0.2.jar', gameVersions: ['1.21', '1.21.1', '1.21.4'], published: '2024-09-01T12:00:00Z' },
    ],
  },
  {
    // No icon: exercises the letter-tile fallback.
    slug: 'cloth-config', title: 'Cloth Config API', loader: 'fabric', icon: false,
    builds: [
      { version: '15.0.140', fileName: 'cloth-config-15.0.140-fabric.jar', gameVersions: ['1.21', '1.21.1', '1.21.4'], published: '2024-08-01T12:00:00Z' },
    ],
  },
  {
    // Required by iris 1.8.8; never in a folder.
    slug: 'fabric-api', title: 'Fabric API', loader: 'fabric', icon: true,
    builds: [
      { version: '0.114.0', fileName: 'fabric-api-0.114.0+1.21.4.jar', gameVersions: ['1.21.4'], published: '2024-12-03T12:00:00Z' },
    ],
  },
  {
    // The only build newer than 1.7.0 is a beta.
    slug: 'entityculling', title: 'Entity Culling', loader: 'fabric', icon: true,
    builds: [
      { version: '1.7.0', fileName: 'entityculling-fabric-1.7.0-mc1.21.1.jar', gameVersions: ['1.21.1'], published: '2024-08-15T12:00:00Z' },
      {
        version: '1.7.1-beta.1', fileName: 'entityculling-fabric-1.7.1-beta.1-mc1.21.1.jar', gameVersions: ['1.21.1'],
        published: '2024-11-01T12:00:00Z', type: 'beta',
      },
    ],
  },
  {
    slug: 'jei', title: 'Just Enough Items', loader: 'forge', icon: true,
    builds: [
      { version: '15.3.0.4', fileName: 'jei-1.20.1-forge-15.3.0.4.jar', gameVersions: ['1.20.1'], published: '2024-02-01T12:00:00Z' },
    ],
  },
  {
    slug: 'create', title: 'Create', loader: 'forge', icon: true,
    builds: [
      { version: '0.5.1.f', fileName: 'create-1.20.1-0.5.1.f.jar', gameVersions: ['1.20.1'], published: '2023-11-20T12:00:00Z' },
    ],
  },
  {
    slug: 'journeymap', title: 'JourneyMap', loader: 'forge', icon: true,
    builds: [
      { version: '5.9.18', fileName: 'journeymap-1.20.1-5.9.18-forge.jar', gameVersions: ['1.20.1'], published: '2024-01-10T12:00:00Z' },
    ],
  },
];

/** A folder entry: a Modrinth build (by slug and version), or a jar Modrinth doesn't know. */
type FolderEntry = { slug: string; version: string } | { unknown: { modId: string; name: string; version: string } };

const UNKNOWN_MOD: FolderEntry = { unknown: { modId: 'my_private_mod', name: 'My Private Mod', version: '1.0.0' } };

const FOLDERS: Record<ScenarioName, Record<string, FolderEntry>> = {
  basic: {
    'sodium-fabric-0.6.0+mc1.21.1.jar': { slug: 'sodium', version: '0.6.0' },
    'iris-fabric-1.8.1+mc1.21.1.jar': { slug: 'iris', version: '1.8.1' },
    'lithium-fabric-0.13.0.jar': { slug: 'lithium', version: '0.13.0' },
    'continuity-3.0.0+1.21.jar': { slug: 'continuity', version: '3.0.0' },
    'modmenu-11.0.2.jar': { slug: 'modmenu', version: '11.0.2' },
    'cloth-config-15.0.140-fabric.jar': { slug: 'cloth-config', version: '15.0.140' },
    'my-private-mod-1.0.0.jar': UNKNOWN_MOD,
  },
  variety: {
    'sodium-fabric-0.6.0+mc1.21.1.jar': { slug: 'sodium', version: '0.6.0' },
    'lithium-fabric-0.13.0.jar': { slug: 'lithium', version: '0.13.0' },
    'modmenu-11.0.2.jar': { slug: 'modmenu', version: '11.0.2' },
    'modmenu-11.0.2 (1).jar': { slug: 'modmenu', version: '11.0.2' },
    'entityculling-fabric-1.7.0-mc1.21.1.jar': { slug: 'entityculling', version: '1.7.0' },
    'cloth-config-15.0.140-fabric.jar': { slug: 'cloth-config', version: '15.0.140' },
    'my-private-mod-1.0.0.jar': UNKNOWN_MOD,
    'jei-1.20.1-forge-15.3.0.4.jar': { slug: 'jei', version: '15.3.0.4' },
    'create-1.20.1-0.5.1.f.jar': { slug: 'create', version: '0.5.1.f' },
    'journeymap-1.20.1-5.9.18-forge.jar': { slug: 'journeymap', version: '5.9.18' },
  },
};

/** Newest first, as Modrinth's `/v2/tag/game_version` returns them. */
export const GAME_VERSIONS = [
  { version: '1.21.4', version_type: 'release', date: '2024-12-03T10:12:57Z', major: false },
  { version: '24w46a', version_type: 'snapshot', date: '2024-11-13T13:24:43Z', major: false },
  { version: '1.21.1', version_type: 'release', date: '2024-08-08T12:24:45Z', major: false },
  { version: '1.21', version_type: 'release', date: '2024-06-13T08:24:03Z', major: true },
  { version: '1.20.1', version_type: 'release', date: '2023-06-12T13:25:51Z', major: false },
];

// ---------------------------------------------------------------------------------------------
// Built catalog: jar bytes and Modrinth API JSON, computed once per test process so every
// mockModrinth() call sees the same bytes and hashes.

export interface MrFile { hashes: { sha1: string; sha512: string }; url: string; filename: string; primary: boolean; size: number }
export interface MrVersion {
  id: string; project_id: string; name: string; version_number: string; version_type: VersionType;
  date_published: string; game_versions: string[]; loaders: string[]; files: MrFile[];
  dependencies: { project_id: string; version_id: null; file_name: null; dependency_type: 'required' }[];
}
export interface MrProject { id: string; slug: string; title: string; icon_url: string | null; project_type: 'mod' }

export interface Catalog {
  projects: Map<string, MrProject>; // by id
  /** Each project's builds, any order. */
  versionsByProject: Map<string, MrVersion[]>;
  versionBySha1: Map<string, MrVersion>;
  /** Decoded cdn.modrinth.com pathname → file bytes and the project it belongs to. */
  files: Map<string, { bytes: Uint8Array; projectId: string }>;
  folders: Record<ScenarioName, Record<string, Uint8Array>>;
}

const CDN = 'https://cdn.modrinth.com';
const projectId = (slug: string) => `P-${slug}`;
const versionId = (slug: string, version: string) => `V-${slug}-${version}`;
export const iconPath = (id: string) => `/data/${id}/icon.png`;

function digest(algo: 'sha1' | 'sha512', bytes: Uint8Array): string {
  return createHash(algo).update(bytes).digest('hex');
}

function modJar(loader: McLoader, modId: string, name: string, version: string, gameVersions: string[]): Uint8Array {
  if (loader === 'fabric') {
    return makeJar({
      'fabric.mod.json': JSON.stringify({
        schemaVersion: 1, id: modId, name, version, depends: { minecraft: `~${gameVersions[gameVersions.length - 1]}` },
      }),
    });
  }
  return makeJar({
    'META-INF/mods.toml': `modLoader = "javafml"
loaderVersion = "[47,)"
[[mods]]
modId = "${modId}"
displayName = "${name}"
version = "${version}"

[[dependencies.${modId}]]
modId = "minecraft"
mandatory = true
versionRange = "[${gameVersions[0]},1.21)"
`,
  });
}

function buildCatalog(): Catalog {
  const catalog: Catalog = {
    projects: new Map(), versionsByProject: new Map(), versionBySha1: new Map(), files: new Map(),
    folders: { basic: {}, variety: {} },
  };
  const jarBytes = new Map<string, Uint8Array>(); // versionId → bytes

  for (const p of PROJECTS) {
    const id = projectId(p.slug);
    catalog.projects.set(id, {
      id, slug: p.slug, title: p.title, icon_url: p.icon ? `${CDN}${iconPath(id)}` : null, project_type: 'mod',
    });
    const versions = p.builds.map((b): MrVersion => {
      const vid = versionId(p.slug, b.version);
      const bytes = modJar(p.loader, p.slug.replaceAll('-', '_'), p.title, b.version, b.gameVersions);
      const path = `/data/${id}/versions/${vid}/${b.fileName}`;
      jarBytes.set(vid, bytes);
      catalog.files.set(path, { bytes, projectId: id });
      const version: MrVersion = {
        id: vid, project_id: id, name: `${p.title} ${b.version}`, version_number: b.version,
        version_type: b.type ?? 'release', date_published: b.published, game_versions: b.gameVersions,
        loaders: [p.loader],
        files: [{
          hashes: { sha1: digest('sha1', bytes), sha512: digest('sha512', bytes) },
          url: `${CDN}/data/${id}/versions/${vid}/${encodeURIComponent(b.fileName)}`,
          filename: b.fileName, primary: true, size: bytes.byteLength,
        }],
        dependencies: (b.requires ?? []).map((slug) => ({
          project_id: projectId(slug), version_id: null, file_name: null, dependency_type: 'required',
        })),
      };
      catalog.versionBySha1.set(version.files[0].hashes.sha1, version);
      return version;
    });
    catalog.versionsByProject.set(id, versions);
  }

  for (const [scenario, folder] of Object.entries(FOLDERS) as [ScenarioName, Record<string, FolderEntry>][]) {
    for (const [fileName, entry] of Object.entries(folder)) {
      catalog.folders[scenario][fileName] = 'unknown' in entry
        ? modJar('fabric', entry.unknown.modId, entry.unknown.name, entry.unknown.version, ['1.21.1'])
        : jarBytes.get(versionId(entry.slug, entry.version))!;
    }
  }
  return catalog;
}

let cached: Catalog | null = null;

export function catalog(): Catalog {
  cached ??= buildCatalog();
  return cached;
}

/** The project a folder jar belongs to, or null for unknown jars. */
export function projectOfJar(scenario: ScenarioName, fileName: string): string | null {
  const entry = FOLDERS[scenario][fileName];
  if (!entry) throw new Error(`No jar ${fileName} in scenario ${scenario}`);
  return 'unknown' in entry ? null : projectId(entry.slug);
}
