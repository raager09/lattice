import { afterEach, describe, expect, it, vi } from 'vitest';
import { readTab, writeTab } from './tab-url.ts';

describe('readTab', () => {
  it('reads known tabs', () => {
    expect(readTab('?tab=updates')).toBe('updates');
    expect(readTab('?x=1&tab=not-ported')).toBe('not-ported');
  });
  it('falls back to all', () => {
    expect(readTab('?tab=zzz')).toBe('all');
    expect(readTab('')).toBe('all');
  });
});

describe('writeTab', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(href: string) {
    const replaceState = vi.fn();
    vi.stubGlobal('location', new URL(href));
    vi.stubGlobal('history', { state: null, replaceState });
    return replaceState;
  }

  it('sets the param and keeps other params', () => {
    const replace = stub('https://x.test/?a=1');
    writeTab('updates');
    expect(replace.mock.calls[0][2]).toBe('/?a=1&tab=updates');
  });
  it('removes the param for all', () => {
    const replace = stub('https://x.test/?tab=updates&a=1');
    writeTab('all');
    expect(replace.mock.calls[0][2]).toBe('/?a=1');
  });
});
