import type { Tab } from '../state/store.ts';

const TABS: readonly Tab[] = ['all', 'updates', 'not-ported', 'current', 'unknown'];

export function readTab(search: string): Tab {
  const value = new URLSearchParams(search).get('tab');
  return TABS.find((t) => t === value) ?? 'all';
}

/** Mirrors the tab into `?tab=` without adding a history entry; `all` is the default and leaves no param. */
export function writeTab(tab: Tab): void {
  const url = new URL(location.href);
  if (tab === 'all') url.searchParams.delete('tab');
  else url.searchParams.set('tab', tab);
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}
