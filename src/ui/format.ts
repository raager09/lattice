import type { GameVersion, Loader } from '../sources/types.ts';

const LOADER_LABELS: Record<Loader, string> = { fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' };
const counts = new Intl.NumberFormat();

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
