import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { folderFromDrop, pickFolder, type FolderAccess } from '../files/index.ts';
import { buildUpdatedZip, createFallbackFolder } from '../files/fallback.ts';
import { scanFiles } from '../scan/pool.ts';
import { detectEnvironment } from '../sources/detect.ts';
import { createCurseForgeSource, fetchCfStatus } from '../sources/curseforge.ts';
import { createModrinthSource, fetchGameVersions } from '../sources/modrinth.ts';
import type { GameVersion, JarId, ScannedJar, Target } from '../sources/types.ts';
import { findLatestBackup, restoreLatest } from '../update/backup.ts';
import { runUpdate, type ModProgress, type UpdateResult } from '../update/updater.ts';
import { identifyAll, lookupAll, type Identification, type Services } from './pipeline.ts';
import { initialState, isMigration, reducer, selectUpdatePlan, type Action, type State } from './store.ts';

export const MODRINTH_FAILED = "Couldn't reach Modrinth. Check your connection and try again.";
export const FOLDER_FAILED = "Couldn't open this folder. Choose it again.";
export const UPDATE_FAILED = "Couldn't update this folder. Check that it's still available and try again.";
export const RESTORE_FAILED = "Couldn't restore the previous versions. Try again.";

export interface LatticeActions {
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

interface Lattice { state: State; actions: LatticeActions }

const LatticeContext = createContext<Lattice | null>(null);

function createActions(
  services: Services,
  stateRef: { readonly current: State },
  dispatch: (a: Action) => void,
  /** Resolves once `/api/cf/status` has been answered (and the services updated). Idempotent. */
  cfReady: () => Promise<void>,
): { actions: LatticeActions; dispose(): void } {
  let scanAbort: AbortController | null = null;
  // Per-folder data the reducer doesn't hold: the ordered scan results and the identification
  // from the shared Modrinth source's most recent identify() (latest() must only see that one).
  let jars: ScannedJar[] = [];
  let ids: Identification | null = null;
  // Single writer lock: update, retry and restore each hold it for their whole folder write,
  // and no new folder can be opened (pick/drop/pickFiles/reset) while it is held.
  let busy = false;
  // The action that hit a permission prompt; Grant Access resumes it.
  let resume: () => Promise<void> = update;

  /** Dispatches and reports whether the reducer accepted the action. */
  const accepted = (a: Action): boolean => {
    const before = stateRef.current;
    dispatch(a);
    return stateRef.current !== before;
  };
  const isCurrent = (runId: number) => stateRef.current.runId === runId;
  const folderFailed = (message: string) => dispatch({ type: 'folderFailed', message });

  async function exclusive(job: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await job();
    } finally {
      busy = false;
    }
  }

  async function loadVersions(): Promise<GameVersion[]> {
    const cached = stateRef.current.versions;
    if (cached.length > 0) return cached;
    // Detection copes without a version list; the next scan tries again.
    return fetchGameVersions().catch(() => []);
  }

  async function lookupAndResolve(runId: number, folder: FolderAccess, identification: Identification, target: Target) {
    const { env } = stateRef.current;
    const migrating = env !== null && target.minecraft !== env.minecraft;
    const [{ mods, cfFailed }, backup] = await Promise.all([
      lookupAll(jars, identification, { target, migrating }, services),
      folder.writable ? findLatestBackup(folder).catch(() => null) : null,
    ]);
    const cf = services.curseforge === null ? 'disabled' : cfFailed ? 'failed' : 'enabled';
    dispatch({ type: 'resolved', runId, mods, cf, hasBackup: backup !== null });
  }

  /** Lists the jars and starts a run for `folder`; null if it can't be read or was refused. */
  async function open(folder: FolderAccess): Promise<{ runId: number; files: File[]; signal: AbortSignal } | null> {
    let files: File[];
    try {
      files = await folder.listJars();
    } catch {
      folderFailed(FOLDER_FAILED);
      return null;
    }
    if (!accepted({ type: 'folderPicked', folder, files })) return null;
    scanAbort?.abort();
    scanAbort = new AbortController();
    jars = [];
    ids = null;
    return { runId: stateRef.current.runId, files, signal: scanAbort.signal };
  }

  async function scan(folder: FolderAccess): Promise<void> {
    const run = await open(folder);
    if (run) await scanRun(folder, run);
  }

  /** Hash, identify, detect and look up: read-only, so it runs without the writer lock. */
  async function scanRun(
    folder: FolderAccess,
    { runId, files, signal }: { runId: number; files: File[]; signal: AbortSignal },
  ): Promise<void> {
    if (files.length === 0) return;
    try {
      const scanned = await scanFiles(
        files,
        {
          onStart: (id) => dispatch({ type: 'jarStarted', runId, id }),
          onDone: (jar) => dispatch({ type: 'jarHashed', runId, jar }),
        },
        signal,
      );
      if (!isCurrent(runId)) return;
      jars = scanned;
      await cfReady(); // overlapped with hashing; bounded by the status timeout
      if (!isCurrent(runId)) return;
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
    if (busy || !folder || !current || !accepted({ type: 'targetChanged', target })) return;
    const { runId } = stateRef.current;
    try {
      await lookupAndResolve(runId, folder, current, target);
    } catch {
      dispatch({ type: 'failed', runId, message: MODRINTH_FAILED });
    }
  }

  /** Statuses depend on whether this is a migration, so overriding the current version can need a new lookup. */
  async function setCurrent(minecraft: string): Promise<void> {
    const wasMigration = isMigration(stateRef.current);
    if (!accepted({ type: 'envOverridden', minecraft })) return;
    const { target } = stateRef.current;
    if (target && isMigration(stateRef.current) !== wasMigration) await setTarget(target);
  }

  async function permitted(folder: FolderAccess, then: () => Promise<void>): Promise<boolean> {
    const granted = await folder.ensurePermission().catch(() => false);
    if (!granted) {
      resume = then;
      dispatch({ type: 'needsPermission', value: true });
    }
    return granted;
  }

  function update(): Promise<void> {
    return exclusive(async () => {
      const { folder, phase } = stateRef.current;
      if (!folder || phase !== 'review' || !(await permitted(folder, update))) return;
      const plan = selectUpdatePlan(stateRef.current);
      if (!accepted({ type: 'updateStarted' })) return;
      const { runId } = stateRef.current;
      const onProgress = (p: ModProgress) => dispatch({ type: 'progress', runId, p });
      try {
        if (folder.writable) {
          dispatch({ type: 'updateFinished', result: await runUpdate(plan, { folder, onProgress }) });
        } else {
          const { zip, fileName, result } = await buildUpdatedZip(plan, await folder.listJars(), { onProgress });
          dispatch({ type: 'updateFinished', result, zip: { blob: zip, fileName } });
        }
      } catch {
        dispatch({ type: 'failed', runId, message: UPDATE_FAILED });
      }
    });
  }

  function retry(id: JarId): Promise<void> {
    return exclusive(async () => {
      const s = stateRef.current;
      const { folder, runId } = s;
      const session = s.result?.session;
      if (s.phase !== 'done' || !folder || !session || !s.failed[id]) return;
      const full = selectUpdatePlan(s);
      const plan = { ...full, updates: full.updates.filter((u) => u.jar.id === id), disable: full.disable.filter((j) => j.id === id) };
      if (plan.updates.length + plan.disable.length === 0) return;
      if (!(await permitted(folder, () => retry(id)))) return;
      let result: UpdateResult;
      try {
        result = await runUpdate(plan, { folder, onProgress: (p) => dispatch({ type: 'progress', runId, p }) }, session);
      } catch {
        result = { session, changes: [], failed: [{ jarId: id, error: 'write_failed' }] };
      }
      dispatch({ type: 'retryFinished', runId, id, result });
    });
  }

  async function restore(): Promise<void> {
    const { folder, phase } = stateRef.current;
    if (!folder?.writable || phase === 'scanning' || phase === 'updating') return;
    // Assigned inside the callback; the cast stops TS narrowing it to null here.
    let run = null as Awaited<ReturnType<typeof open>>;
    await exclusive(async () => {
      if (!(await permitted(folder, restore))) return;
      try {
        const r = await restoreLatest(folder);
        if (r) dispatch({ type: 'restored', count: r.restored });
      } catch {
        folderFailed(RESTORE_FAILED);
        return;
      }
      // Re-open inside the lock so the phase is already `scanning` (no update can start)
      // when the lock is released; the read-only scan then runs outside it.
      run = await open(folder);
    });
    if (run) await scanRun(folder, run);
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
    if (busy) return;
    let folder: FolderAccess | null;
    try {
      folder = await pickFolder();
    } catch {
      folderFailed(FOLDER_FAILED);
      return;
    }
    // Re-checked: a write may have started while the picker was open.
    if (folder && !busy) await scan(folder);
  }

  async function drop(dt: DataTransfer): Promise<void> {
    if (busy) return;
    // folderFromDrop reads the DataTransfer synchronously, before this handler yields.
    const folder = await folderFromDrop(dt).catch(() => null);
    if (!busy) await scan(folder ?? createFallbackFolder([], 'dropped files'));
  }

  const actions: LatticeActions = {
    pick: () => void pick(),
    drop: (dt) => void drop(dt),
    pickFiles: (files, name) => {
      if (!busy) void scan(createFallbackFolder(files, name));
    },
    setTarget: (t) => void setTarget(t),
    setCurrent: (v) => void setCurrent(v),
    toggleSnapshots: () => dispatch({ type: 'toggleSnapshots' }),
    toggle: (id) => dispatch({ type: 'toggle', id }),
    setDisableNotPorted: (v) => dispatch({ type: 'setDisableNotPorted', value: v }),
    keep: (key, id) => dispatch({ type: 'keep', key, id }),
    update: () => void update(),
    retry: (id) => void retry(id),
    restore: () => void restore(),
    grantAccess: () => void grantAccess(),
    reset: () => {
      if (busy || !accepted({ type: 'reset' })) return;
      scanAbort?.abort();
      jars = [];
      ids = null;
    },
  };
  return { actions, dispose: () => scanAbort?.abort() };
}

export function LatticeProvider({ children }: { children: ReactNode }) {
  const [state, reactDispatch] = useReducer(reducer, initialState);
  // Mirrors the reducer synchronously so async actions can read the state their dispatch produced
  // (the new runId, whether an action was accepted). Same pure reducer, same action order.
  const stateRef = useRef(state);
  const [{ controller, cfReady }] = useState(() => {
    const curseforge = createCurseForgeSource();
    // The CurseForge source is passed to the pipeline only while the proxy reports it enabled.
    let cfEnabled = false;
    const services: Services = {
      modrinth: createModrinthSource(),
      get curseforge() { return cfEnabled ? curseforge : null; },
    };
    const dispatch = (a: Action) => {
      stateRef.current = reducer(stateRef.current, a);
      reactDispatch(a);
    };
    let ready: Promise<void> | null = null;
    const cfReady = () => ready ??= fetchCfStatus().then((enabled) => {
      cfEnabled = enabled;
      dispatch({ type: 'cfStatus', cf: enabled ? 'enabled' : 'disabled' });
    });
    return { controller: createActions(services, stateRef, dispatch, cfReady), cfReady };
  });

  useEffect(() => controller.dispose, [controller]);
  useEffect(() => { void cfReady(); }, [cfReady]);

  const updating = state.phase === 'updating';
  useEffect(() => {
    if (!updating) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [updating]);

  const value = useMemo(() => ({ state, actions: controller.actions }), [state, controller]);
  return <LatticeContext.Provider value={value}>{children}</LatticeContext.Provider>;
}

export function useLattice(): Lattice {
  const ctx = useContext(LatticeContext);
  if (!ctx) throw new Error('useLattice must be used inside <LatticeProvider>');
  return ctx;
}
