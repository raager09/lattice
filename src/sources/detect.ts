import type { DetectedEnv, GameVersion, Identified, JarId, Loader, ScannedJar } from './types';

const LOADER_PRIORITY: Loader[] = ['fabric', 'quilt', 'neoforge', 'forge'];
const MIXED_BELOW = 0.8;

function detectLoader(jars: ScannedJar[]): { loader: Loader; mixed: boolean } {
  const counts = new Map<Loader, number>();
  let withMeta = 0;
  for (const jar of jars) {
    if (!jar.meta) continue;
    withMeta++;
    counts.set(jar.meta.loader, (counts.get(jar.meta.loader) ?? 0) + 1);
  }
  if (withMeta === 0) return { loader: 'fabric', mixed: true };

  let loader = LOADER_PRIORITY[0];
  let best = -1;
  for (const l of LOADER_PRIORITY) {
    const n = counts.get(l) ?? 0;
    if (n > best) { loader = l; best = n; }
  }
  // meta.loader === 'quilt' means a quilt-only jar; one in a fabric-majority folder means quilt.
  if (loader === 'fabric' && (counts.get('quilt') ?? 0) >= 1) loader = 'quilt';

  const agreeing = (counts.get(loader) ?? 0) + (loader === 'quilt' ? (counts.get('fabric') ?? 0) : 0);
  return { loader, mixed: agreeing / withMeta < MIXED_BELOW };
}

/** True when `version` occurs in `range` as a whole token (1.21 does not match inside 1.21.1). */
function containsToken(range: string, version: string): boolean {
  let from = 0;
  for (;;) {
    const i = range.indexOf(version, from);
    if (i < 0) return false;
    const before = range[i - 1];
    const after = range[i + version.length];
    const boundedBefore = before === undefined || !/[\d.]/.test(before);
    const boundedAfter = after === undefined || !/[\d.]/.test(after);
    if (boundedBefore && boundedAfter) return true;
    from = i + 1;
  }
}

function newestRelease(versions: GameVersion[]): string {
  return (versions.find((v) => v.type === 'release') ?? versions[0])?.version ?? '';
}

/** Highest count wins; ties go to the earliest (newest) entry in `versions`; unknown versions sort last. */
function pickVersion(counts: Map<string, number>, versions: GameVersion[]): string | null {
  const order = new Map(versions.map((v, i) => [v.version, i]));
  let pick: string | null = null;
  for (const [version, n] of counts) {
    if (pick === null) { pick = version; continue; }
    const pickCount = counts.get(pick) ?? 0;
    const rank = order.get(version) ?? Infinity;
    const pickRank = order.get(pick) ?? Infinity;
    if (n > pickCount || (n === pickCount && rank < pickRank)) pick = version;
  }
  return pick;
}

function detectMinecraft(
  jars: ScannedJar[],
  mr: Map<JarId, Identified>,
  versions: GameVersion[],
): { minecraft: string; mixed: boolean } {
  if (mr.size > 0) {
    const counts = new Map<string, number>();
    for (const { current } of mr.values()) {
      for (const v of new Set(current.gameVersions)) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const known = new Map([...counts].filter(([v]) => versions.some((g) => g.version === v)));
    const minecraft = pickVersion(known.size > 0 ? known : counts, versions);
    if (minecraft !== null) {
      return { minecraft, mixed: (counts.get(minecraft) ?? 0) / mr.size < MIXED_BELOW };
    }
  }

  const ranges = jars.flatMap((j) => (j.meta?.mcRange ? [j.meta.mcRange] : []));
  const counts = new Map<string, number>();
  for (const g of versions) {
    if (g.type !== 'release') continue;
    const n = ranges.filter((r) => containsToken(r, g.version)).length;
    if (n > 0) counts.set(g.version, n);
  }
  const minecraft = pickVersion(counts, versions);
  if (minecraft === null) return { minecraft: newestRelease(versions), mixed: true };
  return { minecraft, mixed: (counts.get(minecraft) ?? 0) / ranges.length < MIXED_BELOW };
}

export function detectEnvironment(
  jars: ScannedJar[],
  mr: Map<JarId, Identified>,
  versions: GameVersion[],
): DetectedEnv {
  // Disabled jars aren't loaded, so they say nothing about what the instance runs.
  const enabled = jars.filter((j) => !j.disabled);
  const ids = new Set(enabled.map((j) => j.id));
  const l = detectLoader(enabled);
  const m = detectMinecraft(enabled, new Map([...mr].filter(([id]) => ids.has(id))), versions);
  return { loader: l.loader, minecraft: m.minecraft, mixed: l.mixed || m.mixed };
}
