import { resolve, type Lookup } from '../sources/resolve.ts';
import type { Identified, JarId, ModSource, ResolvedMod, ScannedJar } from '../sources/types.ts';

export interface Services { modrinth: ModSource; curseforge: ModSource | null }

/** Per-folder identification. `cf` is null when CurseForge is disabled or failed (`cfFailed`). */
export interface Identification { mr: Map<JarId, Identified>; cf: Map<JarId, Identified> | null; cfFailed: boolean }

/** Identifies jars on both sources in parallel. A Modrinth failure rejects; a CurseForge failure never does. */
export async function identifyAll(jars: ScannedJar[], s: Services): Promise<Identification> {
  const cfPromise = s.curseforge ? s.curseforge.identify(jars).catch(() => null) : Promise.resolve(null);
  const [mr, cf] = await Promise.all([s.modrinth.identify(jars), cfPromise]);
  return { mr, cf, cfFailed: s.curseforge !== null && cf === null };
}

/**
 * Looks up the newest compatible builds for `lookup.target` on both sources in parallel and resolves
 * each jar's status. `cfFailed` is true when CurseForge failed here or during identification.
 */
export async function lookupAll(
  jars: ScannedJar[],
  ids: Identification,
  lookup: Lookup,
  s: Services,
): Promise<{ mods: ResolvedMod[]; cfFailed: boolean }> {
  const { curseforge } = s;
  const { target } = lookup;
  const cfIds = ids.cf;
  const askCf = curseforge !== null && cfIds !== null;
  const cfPromise = curseforge && cfIds ? curseforge.latest(cfIds, target).catch(() => null) : Promise.resolve(null);
  const [mrLatest, cfLatest] = await Promise.all([s.modrinth.latest(ids.mr, target), cfPromise]);
  const cf = cfIds && cfLatest ? { identified: cfIds, latest: cfLatest } : null;
  const mods = resolve(jars, { identified: ids.mr, latest: mrLatest }, cf, lookup);
  return { mods, cfFailed: ids.cfFailed || (askCf && cfLatest === null) };
}
