import { describe, expect, it } from 'vitest';
import type { ResolvedMod } from '../sources/types.ts';
import { initialState, type State } from '../state/store.ts';
import { GRID_COLS, scanStatusLine, startsSweepFade, statusClass, waveDelay } from './wave.ts';

describe('waveDelay', () => {
  it('steps 40 ms per diagonal', () => {
    expect(GRID_COLS).toBe(21);
    expect(waveDelay(0)).toBe(0);
    expect(waveDelay(1)).toBe(40);
    expect(waveDelay(21)).toBe(40);
    expect(waveDelay(22)).toBe(80);
  });
  it('honours a custom column count', () => {
    expect(waveDelay(5, 4)).toBe(80);
  });
});

describe('statusClass', () => {
  it('maps statuses to block classes', () => {
    expect(statusClass('update')).toBe('up');
    expect(statusClass('not_ported')).toBe('np');
    expect(statusClass('current')).toBe('ok');
    expect(statusClass('unknown')).toBe('unk');
  });
});

const mod = (id: string, status: ResolvedMod['status']) => ({ jar: { id }, status }) as unknown as ResolvedMod;

function scan(total: number, hashed: number, mods: ResolvedMod[] | null = null): State {
  const order = Array.from({ length: total }, (_, i) => `j${i}.jar`);
  return {
    ...initialState,
    order,
    blocks: Object.fromEntries(order.map((id, i) => [id, i < hashed ? 'hashed' : 'queued'])),
    mods,
  };
}

describe('scanStatusLine', () => {
  it('reads jars until every block is hashed', () => {
    expect(scanStatusLine(scan(42, 41))).toBe('Reading jars…');
  });
  it('looks up once everything is hashed and mods are pending', () => {
    expect(scanStatusLine(scan(42, 42))).toBe('Looking up 42 mods…');
  });
  it('uses the singular for one mod', () => {
    expect(scanStatusLine(scan(1, 1))).toBe('Looking up 1 mod…');
  });
  it('summarizes the result', () => {
    const mods = [
      ...Array.from({ length: 9 }, (_, i) => mod(`u${i}`, 'update')),
      ...Array.from({ length: 4 }, (_, i) => mod(`n${i}`, 'not_ported')),
      ...Array.from({ length: 29 }, (_, i) => mod(`c${i}`, 'current')),
    ];
    expect(scanStatusLine(scan(42, 42, mods))).toBe('9 updates · 4 not ported · 29 current');
  });
  it('adds an unknown segment only when there are unknown mods', () => {
    const mods = [mod('a', 'update'), mod('b', 'unknown'), mod('c', 'unknown')];
    expect(scanStatusLine(scan(3, 3, mods))).toBe('1 update · 0 not ported · 0 current · 2 unknown');
  });
});

describe('startsSweepFade', () => {
  it('fades only on hashing to hashed', () => {
    expect(startsSweepFade('hashing', 'hashed')).toBe(true);
    expect(startsSweepFade('hashed', 'hashed')).toBe(false);
    expect(startsSweepFade('queued', 'hashed')).toBe(false);
  });
});
