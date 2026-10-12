import type { BuildRef, Dependency, Identified, JarId, ResolvedMod, ScannedJar, SourceId, Target } from './types';

export interface SourceData {
  identified: Map<JarId, Identified>;
  latest: Map<JarId, BuildRef | null>;
}

/** What the latest builds were looked up for. `migrating` = the target differs from the folder's current Minecraft version. */
export interface Lookup {
  target: Target;
  migrating: boolean;
}

export function isNewer(latest: BuildRef, current: BuildRef): boolean {
  return latest.id !== current.id && Date.parse(latest.published) > Date.parse(current.published);
}

/**
 * During a migration a jar that doesn't list the target version can't stay: any other build for the
 * target is an update, even an older one (multi-branch mods publish per-version builds out of order,
 * and a downgrade's builds are older by nature). Otherwise only a later build counts.
 */
function statusOf(latest: BuildRef, current: BuildRef, lookup: Lookup): 'update' | 'current' {
  if (lookup.migrating && !current.gameVersions.includes(lookup.target.minecraft)) {
    return latest.id !== current.id ? 'update' : 'current';
  }
  return isNewer(latest, current) ? 'update' : 'current';
}

interface Pick {
  status: ResolvedMod['status'];
  source: SourceId | null;
  identified: Identified | null;
  latest: BuildRef | null;
}

function pick(jarId: JarId, mr: SourceData, cf: SourceData | null, lookup: Lookup): Pick {
  const mrId = mr.identified.get(jarId) ?? null;
  const mrLatest = mr.latest.get(jarId) ?? null;
  const cfId = cf?.identified.get(jarId) ?? null;
  const cfLatest = cf?.latest.get(jarId) ?? null;

  if (mrId && mrLatest) {
    return { status: statusOf(mrLatest, mrId.current, lookup), source: 'modrinth', identified: mrId, latest: mrLatest };
  }
  if (cfId && cfLatest) {
    return { status: statusOf(cfLatest, cfId.current, lookup), source: 'curseforge', identified: cfId, latest: cfLatest };
  }
  if (mrId) return { status: 'not_ported', source: 'modrinth', identified: mrId, latest: null };
  if (cfId) return { status: 'not_ported', source: 'curseforge', identified: cfId, latest: null };
  return { status: 'unknown', source: null, identified: null, latest: null };
}

function keyOf(jar: ScannedJar, identified: Identified | null): string | null {
  if (identified) return `${identified.project.source}:${identified.project.id}`;
  return jar.meta ? `meta:${jar.meta.modId}` : null;
}

export function resolve(jars: ScannedJar[], mr: SourceData, cf: SourceData | null, lookup: Lookup): ResolvedMod[] {
  const picks = jars.map((jar) => pick(jar.id, mr, cf, lookup));
  const keys = jars.map((jar, i) => keyOf(jar, picks[i].identified));

  const keyCounts = new Map<string, number>();
  for (const k of keys) if (k) keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);

  const installedMrProjects = new Set<string>();
  for (const id of mr.identified.values()) installedMrProjects.add(id.project.id);

  return jars.map((jar, i) => {
    const p = picks[i];
    const key = keys[i];
    const duplicate = key !== null && (keyCounts.get(key) ?? 0) >= 2;
    const missingDeps: Dependency[] =
      p.status === 'update' && p.source === 'modrinth' && p.latest
        ? p.latest.requires.filter((d) => !installedMrProjects.has(d.projectId))
        : [];
    return {
      jar,
      status: p.status,
      source: p.source,
      project: p.identified?.project ?? null,
      current: p.identified?.current ?? null,
      latest: p.latest,
      prerelease: p.latest !== null && p.latest.releaseType !== 'release',
      duplicate,
      duplicateKey: duplicate ? key : null,
      missingDeps,
    };
  });
}
