import type { GameVersion, Loader } from '../sources/types.ts';
import type { UpdateResult } from '../update/updater.ts';

const LOADER_LABELS: Record<Loader, string> = { fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' };
const counts = new Intl.NumberFormat();
const plural = new Intl.PluralRules('en');

export const LOADERS = Object.keys(LOADER_LABELS) as Loader[];

export function loaderLabel(l: Loader): string {
  return LOADER_LABELS[l];
}

/** Version names for a menu: releases (plus snapshots/betas when `showSnapshots`), always including `current`. */
export function versionOptions(versions: GameVersion[], showSnapshots: boolean, current: string): string[] {
  const names = versions.filter((x) => showSnapshots || x.type === 'release' || x.version === current).map((x) => x.version);
  return names.includes(current) ? names : [current, ...names];
}

export function formatCount(n: number): string {
  return counts.format(n);
}

/** `1 mod`, `9 mods`: the count through formatCount, then the matching form. */
export function noun(n: number, one: string, other: string): string {
  return `${formatCount(n)} ${plural.select(n) === 'one' ? one : other}`;
}

export function updateLabel(n: number): string {
  return `Update ${noun(n, 'Mod', 'Mods')}`;
}

/** `9 updated · 4 disabled`, plus `· 1 failed` only when something failed. */
export function doneSummary(r: UpdateResult): string {
  const updated = r.changes.filter((c) => c.action === 'updated').length;
  const disabled = r.changes.length - updated;
  const parts = [`${formatCount(updated)} updated`, `${formatCount(disabled)} disabled`];
  if (r.failed.length > 0) parts.push(`${formatCount(r.failed.length)} failed`);
  return parts.join(' · ');
}
