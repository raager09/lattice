import type { BuildRef, Dependency, Identified, JarId, ResolvedMod, ScannedJar, SourceId } from './types';

export interface SourceData {
  identified: Map<JarId, Identified>;
  latest: Map<JarId, BuildRef | null>;
}

export function isNewer(latest: BuildRef, current: BuildRef): boolean {
  return latest.id !== current.id && Date.parse(latest.published) > Date.parse(current.published);
}

interface Pick {
  status: ResolvedMod['status'];
  source: SourceId | null;
  identified: Identified | null;
  latest: BuildRef | null;
}

function pick(jarId: JarId, mr: SourceData, cf: SourceData | null): Pick {
  const mrId = mr.identified.get(jarId) ?? null;
  const mrLatest = mr.latest.get(jarId) ?? null;
  const cfId = cf?.identified.get(jarId) ?? null;
  const cfLatest = cf?.latest.get(jarId) ?? null;

  if (mrId && mrLatest) {
    return { status: isNewer(mrLatest, mrId.current) ? 'update' : 'current', source: 'modrinth', identified: mrId, latest: mrLatest };
  }
  if (cfId && cfLatest) {
    return { status: isNewer(cfLatest, cfId.current) ? 'update' : 'current', source: 'curseforge', identified: cfId, latest: cfLatest };
  }
  if (mrId) return { status: 'not_ported', source: 'modrinth', identified: mrId, latest: null };
  if (cfId) return { status: 'not_ported', source: 'curseforge', identified: cfId, latest: null };
  return { status: 'unknown', source: null, identified: null, latest: null };
}

function keyOf(jar: ScannedJar, identified: Identified | null): string | null {
  if (identified) return `${identified.project.source}:${identified.project.id}`;
  return jar.meta ? `meta:${jar.meta.modId}` : null;
}

export function resolve(jars: ScannedJar[], mr: SourceData, cf: SourceData | null): ResolvedMod[] {
  const picks = jars.map((jar) => pick(jar.id, mr, cf));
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
