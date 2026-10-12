import type { Status } from '../sources/types.ts';
import { selectCounts, type BlockState, type State } from '../state/store.ts';
import { formatCount } from './format.ts';

export const GRID_COLS = 21;

const plural = new Intl.PluralRules('en');
export const noun = (n: number, one: string, other: string) => `${formatCount(n)} ${plural.select(n) === 'one' ? one : other}`;

/** True only on a real hashing to hashed transition; blocks that mount already hashed skip the sweep fade. */
export function startsSweepFade(prev: BlockState, next: BlockState): boolean {
  return prev === 'hashing' && next === 'hashed';
}

/** Diagonal reveal: blocks on the same anti-diagonal pop together, 40 ms per step. */
export function waveDelay(index: number, cols = GRID_COLS): number {
  return (Math.floor(index / cols) + (index % cols)) * 40;
}

export function statusClass(s: Status): 'up' | 'np' | 'ok' | 'unk' {
  switch (s) {
    case 'update': return 'up';
    case 'not_ported': return 'np';
    case 'current': return 'ok';
    case 'unknown': return 'unk';
  }
}

export function scanStatusLine(state: State): string {
  if (state.order.some((id) => state.blocks[id] !== 'hashed')) return 'Reading jars…';
  if (state.mods === null) return `Looking up ${noun(state.order.length, 'mod', 'mods')}…`;
  const c = selectCounts(state);
  const parts = [noun(c.updates, 'update', 'updates'), `${formatCount(c['not-ported'])} not ported`, `${formatCount(c.current)} current`];
  if (c.unknown > 0) parts.push(`${formatCount(c.unknown)} unknown`);
  return parts.join(' · ');
}
