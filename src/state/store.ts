import type { FolderAccess } from '../files/index.ts';
import type { DetectedEnv, Env, GameVersion, JarId, ResolvedMod, ScannedJar, Target } from '../sources/types.ts';
import type { ModProgress, UpdateError, UpdatePlan, UpdateResult } from '../update/updater.ts';

export type Phase = 'idle' | 'scanning' | 'review' | 'updating' | 'done';
export type BlockState = 'queued' | 'hashing' | 'hashed';
export type Tab = 'all' | 'updates' | 'not-ported' | 'current' | 'unknown';

export interface State {
  phase: Phase; runId: number;
  folder: FolderAccess | null; emptyFolder: boolean;
  order: JarId[]; blocks: Record<JarId, BlockState>; jars: ScannedJar[];
  env: DetectedEnv | null; target: Target | null; versions: GameVersion[]; showSnapshots: boolean;
  mods: ResolvedMod[] | null;
  selected: Record<JarId, boolean>; disableNotPorted: boolean; keep: Record<string, JarId>; // duplicateKey → kept jar
  progress: Record<JarId, ModProgress['state']>; failed: Record<JarId, UpdateError>;
  result: UpdateResult | null; zip: { blob: Blob; fileName: string } | null;
  cf: 'unknown' | 'enabled' | 'disabled' | 'failed'; needsPermission: boolean;
  hasBackup: boolean; restored: number | null; error: string | null;
}

export type Action =
  | { type: 'folderPicked'; folder: FolderAccess; files: File[] }               // runId++, phase scanning (idle + emptyFolder if no files)
  | { type: 'jarStarted'; runId: number; id: JarId }
  | { type: 'jarHashed'; runId: number; jar: ScannedJar }
  | { type: 'identified'; runId: number; env: DetectedEnv; versions: GameVersion[] } // target = env + channel 'release'
  | { type: 'resolved'; runId: number; mods: ResolvedMod[]; cf: State['cf']; hasBackup: boolean }
  | { type: 'targetChanged'; target: Target }                                  // runId++, phase scanning, mods null
  | { type: 'envOverridden'; minecraft: string }                               // user override of the current version
  | { type: 'toggleSnapshots' } | { type: 'toggle'; id: JarId } | { type: 'setDisableNotPorted'; value: boolean }
  | { type: 'keep'; key: string; id: JarId }
  | { type: 'updateStarted' } | { type: 'progress'; runId: number; p: ModProgress }
  | { type: 'updateFinished'; result: UpdateResult; zip?: { blob: Blob; fileName: string } }
  | { type: 'retryFinished'; runId: number; id: JarId; result: UpdateResult }  // merged into result; phase stays done
  | { type: 'needsPermission'; value: boolean } | { type: 'restored'; count: number }
  | { type: 'cfStatus'; cf: State['cf'] } | { type: 'failed'; runId: number; message: string }
  | { type: 'folderFailed'; message: string }                                 // error banner only; never changes phase
  | { type: 'reset' };

export const initialState: State = {
  phase: 'idle', runId: 0,
  folder: null, emptyFolder: false,
  order: [], blocks: {}, jars: [],
  env: null, target: null, versions: [], showSnapshots: false,
  mods: null,
  selected: {}, disableNotPorted: true, keep: {},
  progress: {}, failed: {},
  result: null, zip: null,
  cf: 'unknown', needsPermission: false,
  hasBackup: false, restored: null, error: null,
};

function isDownloadableUpdate(m: ResolvedMod): boolean {
  return m.status === 'update' && m.latest !== null && m.latest.downloadUrl !== null;
}

function failuresOf(result: UpdateResult): Record<JarId, UpdateError> {
  return Object.fromEntries(result.failed.map((f) => [f.jarId, f.error]));
}

function without<T>(record: Record<JarId, T>, id: JarId): Record<JarId, T> {
  const { [id]: _removed, ...rest } = record;
  return rest;
}

export function reducer(s: State, a: Action): State {
  // Async results from an earlier run (an older folder or target) are dropped.
  if ('runId' in a && a.runId !== s.runId) return s;

  switch (a.type) {
    case 'folderPicked': {
      if (s.phase === 'updating') return s;
      const base: State = {
        ...initialState,
        runId: s.runId + 1,
        folder: a.folder,
        versions: s.versions,
        showSnapshots: s.showSnapshots,
        cf: s.cf,
        // Restore re-scans the same folder; its "Restored N files" message must survive that.
        restored: a.folder === s.folder ? s.restored : null,
      };
      if (a.files.length === 0) return { ...base, phase: 'idle', emptyFolder: true };
      const order = a.files.map((f) => f.name);
      return { ...base, phase: 'scanning', order, blocks: Object.fromEntries(order.map((id) => [id, 'queued'])) };
    }
    case 'jarStarted':
      return { ...s, blocks: { ...s.blocks, [a.id]: 'hashing' } };
    case 'jarHashed':
      return { ...s, blocks: { ...s.blocks, [a.jar.id]: 'hashed' }, jars: [...s.jars, a.jar] };
    case 'identified':
      return {
        ...s,
        env: a.env,
        versions: a.versions,
        target: { minecraft: a.env.minecraft, loader: a.env.loader, channel: 'release' },
      };
    case 'resolved':
      return {
        ...s,
        phase: 'review',
        mods: a.mods,
        cf: a.cf,
        hasBackup: a.hasBackup,
        // Disabled jars start unselected: updating one is rarely what someone turning it off wanted.
        selected: Object.fromEntries(
          a.mods.filter((m) => isDownloadableUpdate(m) && !m.jar.disabled).map((m) => [m.jar.id, true]),
        ),
      };
    case 'targetChanged':
      // No folder to look up (idle), or the plan is in flight or already applied.
      if (s.phase === 'idle' || s.phase === 'updating' || s.phase === 'done') return s;
      return {
        ...s,
        runId: s.runId + 1,
        phase: 'scanning',
        target: a.target,
        mods: null,
        blocks: Object.fromEntries(s.order.map((id) => [id, 'hashed'])),
        error: null,
      };
    case 'envOverridden':
      if (s.phase === 'updating' || s.env === null) return s;
      return { ...s, env: { ...s.env, minecraft: a.minecraft } };
    case 'toggleSnapshots':
      return { ...s, showSnapshots: !s.showSnapshots };
    case 'toggle':
      return { ...s, selected: { ...s.selected, [a.id]: !s.selected[a.id] } };
    case 'setDisableNotPorted':
      return { ...s, disableNotPorted: a.value };
    case 'keep':
      return { ...s, keep: { ...s.keep, [a.key]: a.id } };
    case 'updateStarted':
      if (s.phase !== 'review') return s;
      return {
        ...s, phase: 'updating', progress: {}, failed: {}, result: null, zip: null,
        needsPermission: false, restored: null, error: null,
      };
    case 'progress': {
      const { jarId, state, error } = a.p;
      const failed = state === 'failed' && error ? { ...s.failed, [jarId]: error } : without(s.failed, jarId);
      return { ...s, progress: { ...s.progress, [jarId]: state }, failed };
    }
    case 'updateFinished':
      return {
        ...s,
        phase: 'done',
        result: a.result,
        zip: a.zip ?? null,
        failed: failuresOf(a.result),
        hasBackup: s.hasBackup || (a.result.session !== null && a.result.changes.length > 0),
      };
    case 'retryFinished': {
      if (s.phase !== 'done' || s.result === null) return s;
      const result: UpdateResult = {
        session: s.result.session,
        changes: [...s.result.changes, ...a.result.changes],
        failed: [...s.result.failed.filter((f) => f.jarId !== a.id), ...a.result.failed],
      };
      return {
        ...s,
        result,
        failed: failuresOf(result),
        hasBackup: s.hasBackup || a.result.changes.length > 0,
      };
    }
    case 'needsPermission':
      return { ...s, needsPermission: a.value };
    case 'restored':
      return { ...s, restored: a.count };
    case 'cfStatus':
      return { ...s, cf: a.cf };
    case 'failed':
      return {
        ...s,
        error: a.message,
        // A failed scan or lookup leaves nothing to review; a failed update run returns to review.
        phase: s.phase === 'scanning' ? 'idle' : s.phase === 'updating' ? 'review' : s.phase,
      };
    case 'folderFailed':
      // Opening another folder failed: the current run (and its phase) carries on untouched.
      if (s.phase === 'updating') return s;
      return { ...s, error: a.message };
    case 'reset':
      if (s.phase === 'updating') return s;
      // runId keeps counting so results from before the reset are still recognized as stale.
      return { ...initialState, runId: s.runId + 1, cf: s.cf, versions: s.versions };
  }
}

export function isMigration(s: State): boolean {
  return s.env !== null && s.target !== null && s.target.minecraft !== s.env.minecraft;
}

const NO_ENV: Env = { minecraft: '', loader: 'fabric' };

export function selectUpdatePlan(s: State): UpdatePlan {
  const from: Env = s.env ? { minecraft: s.env.minecraft, loader: s.env.loader } : NO_ENV;
  const to: Env = s.target ? { minecraft: s.target.minecraft, loader: s.target.loader } : NO_ENV;
  const mods = s.mods ?? [];
  const migrating = isMigration(s);

  const disable = mods
    .filter((m) => {
      if (migrating && s.disableNotPorted && m.status === 'not_ported' && !m.jar.disabled) return true;
      const kept = m.duplicateKey !== null ? s.keep[m.duplicateKey] : undefined;
      return kept !== undefined && kept !== m.jar.id;
    })
    .map((m) => m.jar);
  const disabled = new Set(disable.map((j) => j.id));

  const updates = mods
    .filter((m) => isDownloadableUpdate(m) && s.selected[m.jar.id] && !disabled.has(m.jar.id))
    .map((m) => ({ jar: m.jar, build: m.latest! }));

  return { from, to, updates, disable };
}

const TAB_STATUS: Record<Exclude<Tab, 'all'>, ResolvedMod['status']> = {
  updates: 'update',
  'not-ported': 'not_ported',
  current: 'current',
  unknown: 'unknown',
};

export function filterByTab(mods: ResolvedMod[], tab: Tab): ResolvedMod[] {
  if (tab === 'all') return mods;
  const status = TAB_STATUS[tab];
  return mods.filter((m) => m.status === status);
}

export function selectCounts(s: State): Record<Tab, number> {
  const mods = s.mods ?? [];
  const counts: Record<Tab, number> = { all: mods.length, updates: 0, 'not-ported': 0, current: 0, unknown: 0 };
  for (const tab of Object.keys(TAB_STATUS) as Exclude<Tab, 'all'>[]) counts[tab] = filterByTab(mods, tab).length;
  return counts;
}
