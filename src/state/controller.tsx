import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { folderFromDrop, pickFolder, type FolderAccess } from '../files/index.ts';
import { buildUpdatedZip, createFallbackFolder } from '../files/fallback.ts';
import { scanFiles } from '../scan/pool.ts';
import { detectEnvironment } from '../sources/detect.ts';
import { createModrinthSource, fetchGameVersions } from '../sources/modrinth.ts';
import type { GameVersion, JarId, ScannedJar, Target } from '../sources/types.ts';
import { findLatestBackup, restoreLatest } from '../update/backup.ts';
import { runUpdate, type ModProgress, type UpdateResult } from '../update/updater.ts';
import { identifyAll, lookupAll, type Identification, type Services } from './pipeline.ts';
import { initialState, reducer, selectUpdatePlan, type Action, type State } from './store.ts';

export const MODRINTH_FAILED = "Couldn't reach Modrinth. Check your connection and try again.";
export const FOLDER_FAILED = "Couldn't open this folder. Choose it again.";
export const UPDATE_FAILED = "Couldn't update this folder. Check that it's still available and try again.";
export const RESTORE_FAILED = "Couldn't restore the previous versions. Try again.";

export interface ModsyncActions {
  pick(): void;
  drop(dt: DataTransfer): void;
  pickFiles(files: File[], name: string): void;
  setTarget(t: Target): void;
  setCurrent(v: string): void;
  toggleSnapshots(): void;
  toggle(id: JarId): void;
  setDisableNotPorted(v: boolean): void;
  keep(key: string, id: JarId): void;
  update(): void;
  retry(id: JarId): void;
  restore(): void;
  grantAccess(): void;
  reset(): void;
}

interface Modsync { state: State; actions: ModsyncActions }

const ModsyncContext = createContext<Modsync | null>(null);

function createActions(
  services: Services,
  stateRef: { readonly current: State },
  dispatch: (a: Action) => void,
): { actions: ModsyncActions; dispose(): void } {
  let scanAbort: AbortController | null = null;
  // Per-folder data the reducer doesn't hold: the ordered scan results and the identification
  // from the shared Modrinth source's most recent identify() (latest() must only see that one).
  let jars: ScannedJar[] = [];
  let ids: Identification | null = null;
  let restoring = false;
  const retrying = new Set<JarId>();
  // The action that hit a permission prompt; Grant Access resumes it.
  let resume: () => Promise<void> = update;

  /** Dispatches and reports whether the reducer accepted the action. */
  const accepted = (a: Action): boolean => {
    const before = stateRef.current;
    dispatch(a);
    return stateRef.current !== before;
  };
  const isCurrent = (runId: number) => stateRef.current.runId === runId;
  const fail = (message: string) => dispatch({ type: 'failed', runId: stateRef.current.runId, message });

  async function loadVersions(): Promise<GameVersion[]> {
    const cached = stateRef.current.versions;
    if (cached.length > 0) return cached;
    // Detection copes without a version list; the next scan tries again.
    return fetchGameVersions().catch(() => []);
  }

  async function lookupAndResolve(runId: number, folder: FolderAccess, identification: Identification, target: Target) {
    const [{ mods, cfFailed }, backup] = await Promise.all([
      lookupAll(jars, identification, target, services),
      folder.writable ? findLatestBackup(folder).catch(() => null) : null,
    ]);
    const cf = services.curseforge === null ? 'disabled' : cfFailed ? 'failed' : 'enabled';
    dispatch({ type: 'resolved', runId, mods, cf, hasBackup: backup !== null });
  }

  async function scan(folder: FolderAccess): Promise<void> {
    let files: File[];
    try {
      files = await folder.listJars();
    } catch {
      fail(FOLDER_FAILED);
      return;
    }
    if (!accepted({ type: 'folderPicked', folder, files })) return;
    const { runId } = stateRef.current;
    scanAbort?.abort();
    scanAbort = new AbortController();
    jars = [];
    ids = null;
    if (files.length === 0) return;

    try {
      const scanned = await scanFiles(
        files,
        {
          onStart: (id) => dispatch({ type: 'jarStarted', runId, id }),
          onDone: (jar) => dispatch({ type: 'jarHashed', runId, jar }),
        },
        scanAbort.signal,
      );
      if (!isCurrent(runId)) return;
      jars = scanned;
      const [identification, versions] = await Promise.all([identifyAll(scanned, services), loadVersions()]);
      if (!isCurrent(runId)) return;
      ids = identification;
      const env = detectEnvironment(scanned, identification.mr, versions);
      dispatch({ type: 'identified', runId, env, versions });
      await lookupAndResolve(runId, folder, identification, { minecraft: env.minecraft, loader: env.loader, channel: 'release' });
    } catch {
      // Dropped by the reducer if a newer run has started.
      dispatch({ type: 'failed', runId, message: MODRINTH_FAILED });
    }
  }

  async function setTarget(target: Target): Promise<void> {
    const { folder } = stateRef.current;
    const current = ids;
    if (!folder || !current || !accepted({ type: 'targetChanged', target })) return;
    const { runId } = stateRef.current;
    try {
      await lookupAndResolve(runId, folder, current, target);
    } catch {
      dispatch({ type: 'failed', runId, message: MODRINTH_FAILED });
    }
  }

  async function permitted(folder: FolderAccess, then: () => Promise<void>): Promise<boolean> {
    const granted = await folder.ensurePermission().catch(() => false);
    if (!granted) {
      resume = then;
      dispatch({ type: 'needsPermission', value: true });
    }
    return granted;
  }

  async function update(): Promise<void> {
    const { folder, phase } = stateRef.current;
    if (!folder || phase !== 'review' || restoring || !(await permitted(folder, update))) return;
    const plan = selectUpdatePlan(stateRef.current);
    if (!accepted({ type: 'updateStarted' })) return; // one update run at a time
    const onProgress = (p: ModProgress) => dispatch({ type: 'progress', p });
    try {
      if (folder.writable) {
        dispatch({ type: 'updateFinished', result: await runUpdate(plan, { folder, onProgress }) });
      } else {
        const { zip, fileName, result } = await buildUpdatedZip(plan, await folder.listJars(), { onProgress });
        dispatch({ type: 'updateFinished', result, zip: { blob: zip, fileName } });
      }
    } catch {
      fail(UPDATE_FAILED);
    }
  }

  async function retry(id: JarId): Promise<void> {
    const s = stateRef.current;
    const session = s.result?.session;
    if (s.phase !== 'done' || !s.folder || !session || !s.failed[id] || retrying.has(id)) return;
    const full = selectUpdatePlan(s);
    const plan = { ...full, updates: full.updates.filter((u) => u.jar.id === id), disable: full.disable.filter((j) => j.id === id) };
    if (plan.updates.length + plan.disable.length === 0) return;
    retrying.add(id);
    try {
      if (!(await permitted(s.folder, () => retry(id)))) return;
      let result: UpdateResult;
      try {
        result = await runUpdate(plan, { folder: s.folder, onProgress: (p) => dispatch({ type: 'progress', p }) }, session);
      } catch {
        result = { session, changes: [], failed: [{ jarId: id, error: 'write_failed' }] };
      }
      dispatch({ type: 'retryFinished', id, result });
    } finally {
      retrying.delete(id);
    }
  }

  async function restore(): Promise<void> {
    const { folder, phase } = stateRef.current;
    if (!folder?.writable || phase === 'scanning' || phase === 'updating' || restoring || retrying.size > 0) return;
    restoring = true;
    try {
      if (!(await permitted(folder, restore))) return;
      try {
        const r = await restoreLatest(folder);
        if (r) dispatch({ type: 'restored', count: r.restored });
      } catch {
        fail(RESTORE_FAILED);
        return;
      }
      await scan(folder);
    } finally {
      restoring = false;
    }
  }

  async function grantAccess(): Promise<void> {
    const { folder } = stateRef.current;
    if (!folder || !(await folder.ensurePermission().catch(() => false))) return;
    dispatch({ type: 'needsPermission', value: false });
    const next = resume;
    resume = update;
    await next();
  }

  async function pick(): Promise<void> {
    let folder: FolderAccess | null;
    try {
      folder = await pickFolder();
    } catch {
      fail(FOLDER_FAILED);
      return;
    }
    if (folder) await scan(folder);
  }

  async function drop(dt: DataTransfer): Promise<void> {
    // folderFromDrop reads the DataTransfer synchronously, before this handler yields.
    const folder = await folderFromDrop(dt).catch(() => null);
    await scan(folder ?? createFallbackFolder([], 'dropped files'));
  }

  const actions: ModsyncActions = {
    pick: () => void pick(),
    drop: (dt) => void drop(dt),
    pickFiles: (files, name) => void scan(createFallbackFolder(files, name)),
    setTarget: (t) => void setTarget(t),
    setCurrent: (v) => dispatch({ type: 'envOverridden', minecraft: v }),
    toggleSnapshots: () => dispatch({ type: 'toggleSnapshots' }),
    toggle: (id) => dispatch({ type: 'toggle', id }),
    setDisableNotPorted: (v) => dispatch({ type: 'setDisableNotPorted', value: v }),
    keep: (key, id) => dispatch({ type: 'keep', key, id }),
    update: () => void update(),
    retry: (id) => void retry(id),
    restore: () => void restore(),
    grantAccess: () => void grantAccess(),
    reset: () => {
      if (!accepted({ type: 'reset' })) return;
      scanAbort?.abort();
      jars = [];
      ids = null;
    },
  };
  return { actions, dispose: () => scanAbort?.abort() };
}

export function ModsyncProvider({ children }: { children: ReactNode }) {
  const [state, reactDispatch] = useReducer(reducer, initialState);
  // Mirrors the reducer synchronously so async actions can read the state their dispatch produced
  // (the new runId, whether an action was accepted). Same pure reducer, same action order.
  const stateRef = useRef(state);
  const [controller] = useState(() =>
    createActions({ modrinth: createModrinthSource(), curseforge: null }, stateRef, (a) => {
      stateRef.current = reducer(stateRef.current, a);
      reactDispatch(a);
    }),
  );

  useEffect(() => controller.dispose, [controller]);

  const updating = state.phase === 'updating';
  useEffect(() => {
    if (!updating) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [updating]);

  const value = useMemo(() => ({ state, actions: controller.actions }), [state, controller]);
  return <ModsyncContext.Provider value={value}>{children}</ModsyncContext.Provider>;
}

export function useModsync(): Modsync {
  const ctx = useContext(ModsyncContext);
  if (!ctx) throw new Error('useModsync must be used inside <ModsyncProvider>');
  return ctx;
}
