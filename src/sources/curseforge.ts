import { fetchJson } from '../net/http.ts';
import type { BuildRef, Identified, JarId, Loader, ModSource, ProjectInfo, ScannedJar, Target } from './types.ts';

export const CF_LOADER = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 } as const satisfies Record<Loader, number>;

const SHA1_ALGO = 1;
const RELEASE_TYPE = { 1: 'release', 2: 'beta', 3: 'alpha' } as const;

interface CfFile {
  id: number; displayName: string; fileName: string; fileDate: string; fileLength: number;
  releaseType: number; gameVersions: string[]; hashes: { value: string; algo: number }[];
  fileFingerprint: number; downloadUrl: string | null;
}
interface CfFileIndex { gameVersion: string; fileId: number; releaseType: number; modLoader?: number | null }
interface CfMod {
  id: number; name: string; slug: string; links: { websiteUrl: string };
  logo?: { thumbnailUrl: string } | null; allowModDistribution?: boolean | null;
  latestFilesIndexes: CfFileIndex[];
}
interface CfFingerprints { data: { exactMatches: { id: number; file: CfFile }[] } }

type FetchOpts = { fetch?: typeof fetch; base?: string };

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function toProject(mod: CfMod): ProjectInfo {
  return {
    source: 'curseforge', id: String(mod.id), slug: mod.slug, title: mod.name,
    iconUrl: mod.logo?.thumbnailUrl ?? null, pageUrl: mod.links.websiteUrl,
  };
}

function sha1Of(file: CfFile): string | null {
  const hash = file.hashes.find((h) => h.algo === SHA1_ALGO);
  return hash ? hash.value.toLowerCase() : null;
}

/** Null when the file has no SHA-1 to verify a download against. */
function toBuild(file: CfFile, mod: CfMod): BuildRef | null {
  const sha1 = sha1Of(file);
  if (sha1 === null) return null;
  const downloadable = file.downloadUrl !== null && mod.allowModDistribution !== false;
  return {
    source: 'curseforge', id: String(file.id), versionNumber: file.displayName, fileName: file.fileName,
    downloadUrl: downloadable ? `/api/cf/download?fileId=${file.id}` : null,
    size: file.fileLength, hash: { algo: 'sha1', value: sha1 }, gameVersions: file.gameVersions,
    releaseType: RELEASE_TYPE[file.releaseType as 1 | 2 | 3] ?? 'release', published: file.fileDate,
    changelogUrl: `${mod.links.websiteUrl}/files/${file.id}`, requires: [],
  };
}

function loaderIds(loader: Loader): number[] {
  return loader === 'quilt' ? [CF_LOADER.quilt, CF_LOADER.fabric] : [CF_LOADER[loader]];
}

/** The highest file id among the mod's indexed files that suit `target`, or null. */
function chooseFileId(mod: CfMod, target: Target): number | null {
  const loaders = loaderIds(target.loader);
  const maxType = target.channel === 'release' ? 1 : 3;
  let best: number | null = null;
  for (const i of mod.latestFilesIndexes) {
    if (i.gameVersion !== target.minecraft || i.modLoader == null || !loaders.includes(i.modLoader)) continue;
    if (i.releaseType < 1 || i.releaseType > maxType) continue;
    if (best === null || i.fileId > best) best = i.fileId;
  }
  return best;
}

const STATUS_TIMEOUT_MS = 3000;
/** The proxy rejects lists longer than this. */
const MAX_ITEMS = 1000;

/** True only when the proxy answers `{ enabled: true }` in time; any failure or hang means disabled. */
export async function fetchCfStatus(fetchImpl?: typeof fetch, timeoutMs = STATUS_TIMEOUT_MS): Promise<boolean> {
  const signal = AbortSignal.timeout(timeoutMs);
  const doFetch = fetchImpl ?? globalThis.fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });
  try {
    const body = await Promise.race([
      fetchJson<{ enabled?: unknown }>('/api/cf/status', { signal }, { fetch: doFetch, retries: 0 }),
      timedOut,
    ]);
    return body.enabled === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += MAX_ITEMS) out.push(items.slice(i, i + MAX_ITEMS));
  return out;
}

export function createCurseForgeSource(opts: FetchOpts = {}): ModSource {
  const base = opts.base ?? '/api/cf';
  const retry = { fetch: opts.fetch };
  // JarId -> its CurseForge mod, remembered by identify() so latest() can read latestFilesIndexes.
  const modByJar = new Map<JarId, CfMod>();

  return {
    id: 'curseforge',

    async identify(jars: ScannedJar[]) {
      const jarsByFingerprint = new Map<number, JarId[]>();
      for (const jar of jars) {
        if (jar.cfFingerprint === 0 || jar.sha1 === '') continue;
        const ids = jarsByFingerprint.get(jar.cfFingerprint);
        if (ids) ids.push(jar.id);
        else jarsByFingerprint.set(jar.cfFingerprint, [jar.id]);
      }
      const result = new Map<JarId, Identified>();
      if (jarsByFingerprint.size === 0) return result;

      const exactMatches = (await Promise.all(chunks([...jarsByFingerprint.keys()]).map((fingerprints) =>
        fetchJson<CfFingerprints>(`${base}/fingerprints`, post({ fingerprints }), retry)))
      ).flatMap((r) => r.data.exactMatches);
      if (exactMatches.length === 0) return result;
      const mods = (await Promise.all(chunks([...new Set(exactMatches.map((m) => m.id))]).map((modIds) =>
        fetchJson<{ data: CfMod[] }>(`${base}/mods`, post({ modIds }), retry)))
      ).flatMap((r) => r.data);
      const modById = new Map(mods.map((m) => [m.id, m]));

      for (const match of exactMatches) {
        const mod = modById.get(match.id);
        const current = mod && toBuild(match.file, mod);
        if (!mod || !current) continue;
        const project = toProject(mod);
        for (const jarId of jarsByFingerprint.get(match.file.fileFingerprint) ?? []) {
          modByJar.set(jarId, mod);
          result.set(jarId, { project, current });
        }
      }
      return result;
    },

    async latest(identified: Map<JarId, Identified>, target: Target) {
      const result = new Map<JarId, BuildRef | null>();
      const chosen = new Map<JarId, number>();
      for (const [jarId, { current }] of identified) {
        result.set(jarId, null);
        const mod = modByJar.get(jarId);
        const fileId = mod ? chooseFileId(mod, target) : null;
        if (fileId === null) continue;
        if (String(fileId) === current.id) result.set(jarId, current);
        else chosen.set(jarId, fileId);
      }
      if (chosen.size === 0) return result;

      const files = (await Promise.all(chunks([...new Set(chosen.values())]).map((fileIds) =>
        fetchJson<{ data: CfFile[] }>(`${base}/files`, post({ fileIds }), retry)))
      ).flatMap((r) => r.data);
      const fileById = new Map(files.map((f) => [f.id, f]));
      for (const [jarId, fileId] of chosen) {
        const file = fileById.get(fileId);
        if (file) result.set(jarId, toBuild(file, modByJar.get(jarId)!));
      }
      return result;
    },
  };
}
