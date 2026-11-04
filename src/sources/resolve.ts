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

function candidate(source: SourceId, identified: Identified | null, latest: BuildRef | null, lookup: Lookup): Pick | null {
  if (!identified || !latest) return null;
  return { status: statusOf(latest, identified.current, lookup), source, identified, latest };
}

const publishedAt = (b: BuildRef) => Date.parse(b.published) || 0;

/**
 * When both sites have a build for the target: an update beats current, a downloadable update beats
 * one CurseForge won't hand out, then the later `published` wins. Ties go to Modrinth.
 */
function better(mr: Pick, cf: Pick): Pick {
  if (mr.status !== cf.status) return cf.status === 'update' ? cf : mr;
  if (mr.status !== 'update') return mr;
  const mrOpen = mr.latest!.downloadUrl !== null;
  const cfOpen = cf.latest!.downloadUrl !== null;
  if (mrOpen !== cfOpen) return cfOpen ? cf : mr;
  return publishedAt(cf.latest!) > publishedAt(mr.latest!) ? cf : mr;
}

function pick(jarId: JarId, mr: SourceData, cf: SourceData | null, lookup: Lookup): Pick {
  const mrId = mr.identified.get(jarId) ?? null;
  const cfId = cf?.identified.get(jarId) ?? null;
  const mrPick = candidate('modrinth', mrId, mr.latest.get(jarId) ?? null, lookup);
  const cfPick = candidate('curseforge', cfId, cf?.latest.get(jarId) ?? null, lookup);

  if (mrPick && cfPick) return better(mrPick, cfPick);
  const only = mrPick ?? cfPick;
  if (only) return only;
  if (mrId) return { status: 'not_ported', source: 'modrinth', identified: mrId, latest: null };
  if (cfId) return { status: 'not_ported', source: 'curseforge', identified: cfId, latest: null };
  return { status: 'unknown', source: null, identified: null, latest: null };
}

const slugKey = (s: string) => s.toLowerCase().replaceAll('_', '-');

/**
 * Whether the folder already has a required dependency. A Modrinth match on the project is exact.
 * Jars Modrinth didn't identify still count when their loader mod id, or the slug of the CurseForge
 * project they matched, equals the dependency's Modrinth slug (`fabric-api`, `cloth-config`). Mod ids
 * and slugs usually agree, but nothing enforces it, so a mod installed under another id still warns.
 * Disabled jars aren't loaded, so they never count.
 */
export function installedCheck(
  jars: ScannedJar[],
  mr: Map<JarId, Identified>,
  cf: Map<JarId, Identified> | null,
): (dep: Dependency) => boolean {
  const ids = new Set<string>();
  const slugs = new Set<string>();
  for (const jar of jars) {
    if (jar.disabled) continue;
    const onMr = mr.get(jar.id);
    if (onMr) ids.add(onMr.project.id);
    const onCf = cf?.get(jar.id);
    if (onCf) slugs.add(slugKey(onCf.project.slug));
    if (jar.meta) slugs.add(slugKey(jar.meta.modId));
  }
  return (dep) => ids.has(dep.projectId) || (dep.slug !== '' && slugs.has(slugKey(dep.slug)));
}

function keyOf(jar: ScannedJar, identified: Identified | null): string | null {
  if (identified) return `${identified.project.source}:${identified.project.id}`;
  return jar.meta ? `meta:${jar.meta.modId}` : null;
}

export function resolve(jars: ScannedJar[], mr: SourceData, cf: SourceData | null, lookup: Lookup): ResolvedMod[] {
  const picks = jars.map((jar) => pick(jar.id, mr, cf, lookup));
  // Keyed on the Modrinth identity when there is one, whichever site won, so two copies of a mod
  // still pair up when one copy's newest build is on CurseForge and the other's on Modrinth.
  const keys = jars.map((jar) => keyOf(jar, mr.identified.get(jar.id) ?? cf?.identified.get(jar.id) ?? null));

  // Only enabled jars pair up as duplicates: a disabled copy next to an enabled one isn't loaded,
  // so it is flagged on its own row instead of asking which one to keep.
  const keyCounts = new Map<string, number>();
  const enabledKeys = new Set<string>();
  jars.forEach((jar, i) => {
    const k = keys[i];
    if (!k || jar.disabled) return;
    keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    enabledKeys.add(k);
  });

  const installed = installedCheck(jars, mr.identified, cf?.identified ?? null);

  return jars.map((jar, i) => {
    const p = picks[i];
    const key = keys[i];
    const duplicate = key !== null && !jar.disabled && (keyCounts.get(key) ?? 0) >= 2;
    const missingDeps: Dependency[] =
      p.status === 'update' && p.source === 'modrinth' && p.latest
        ? p.latest.requires.filter((d) => !installed(d))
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
      duplicateOfEnabled: jar.disabled && key !== null && enabledKeys.has(key),
      missingDeps,
    };
  });
}
