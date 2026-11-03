import { describe, expect, it } from 'vitest';
import type { FolderAccess } from '../files/index.ts';
import type { BuildRef, DetectedEnv, ResolvedMod, ScannedJar, Status } from '../sources/types.ts';
import type { UpdateResult } from '../update/updater.ts';
import {
  filterByTab,
  initialState,
  isMigration,
  reducer,
  selectCounts,
  selectUpdatePlan,
  type Action,
  type State,
  type Tab,
} from './store.ts';

function fakeFolder(name = 'mods', writable = true): FolderAccess {
  const no = async (): Promise<never> => {
    throw new Error('not used');
  };
  return { name, writable, listJars: no, read: no, write: no, remove: no, list: no, ensurePermission: async () => true };
}
function file(name: string): File {
  return new File([new Uint8Array([1])], name);
}
function jar(id: string): ScannedJar {
  return { id, fileName: id, size: 1, sha1: `sha-${id}`, cfFingerprint: 0, meta: null, disabled: id.endsWith('.jar.disabled') };
}
function build(id: string, extra: Partial<BuildRef> = {}): BuildRef {
  return {
    source: 'modrinth', id, versionNumber: id, fileName: `${id}.jar`, downloadUrl: 'https://cdn.modrinth.com/x',
    size: 1, hash: { algo: 'sha512', value: 'a' }, gameVersions: ['1.21.1'], releaseType: 'release',
    published: '2025-01-01T00:00:00Z', changelogUrl: '', requires: [], ...extra,
  };
}
function mod(id: string, status: Status, extra: Partial<ResolvedMod> = {}): ResolvedMod {
  return {
    jar: jar(id), status, source: status === 'unknown' ? null : 'modrinth', project: null,
    current: status === 'unknown' ? null : build(`${id}-old`),
    latest: status === 'update' || status === 'current' ? build(`${id}-new`) : null,
    prerelease: false, duplicate: false, duplicateKey: null, duplicateOfEnabled: false, missingDeps: [], ...extra,
  };
}

const env: DetectedEnv = { minecraft: '1.21.1', loader: 'fabric', mixed: false };

function run(actions: Action[], from: State = initialState): State {
  return actions.reduce(reducer, from);
}

/** A folder scanned, identified and resolved with `mods` (runId 1). */
function reviewed(mods: ResolvedMod[], folder = fakeFolder()): State {
  return run([
    { type: 'folderPicked', folder, files: mods.map((m) => file(m.jar.id)) },
    ...mods.map((m): Action => ({ type: 'jarHashed', runId: 1, jar: m.jar })),
    { type: 'identified', runId: 1, env, versions: [] },
    { type: 'resolved', runId: 1, mods, cf: 'disabled', hasBackup: false },
  ]);
}

describe('reducer', () => {
  it('ignores actions tagged with a stale runId', () => {
    const s = run([
      { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar')] },
      { type: 'targetChanged', target: { minecraft: '1.21.4', loader: 'fabric', channel: 'release' } },
    ]);
    expect(s.runId).toBe(2);
    const stale = reducer(s, { type: 'resolved', runId: 1, mods: [mod('a.jar', 'update')], cf: 'disabled', hasBackup: true });
    expect(stale).toBe(s);
    expect(reducer(s, { type: 'jarHashed', runId: 1, jar: jar('a.jar') })).toBe(s);
    expect(reducer(s, { type: 'failed', runId: 1, message: 'x' })).toBe(s);
  });

  it('an empty folder stays idle and flags emptyFolder', () => {
    const s = reducer(initialState, { type: 'folderPicked', folder: fakeFolder(), files: [] });
    expect(s.phase).toBe('idle');
    expect(s.emptyFolder).toBe(true);
  });

  it('a folder with jars starts scanning with every block queued', () => {
    const s = reducer(initialState, { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar'), file('b.jar')] });
    expect(s.phase).toBe('scanning');
    expect(s.runId).toBe(1);
    expect(s.emptyFolder).toBe(false);
    expect(s.order).toEqual(['a.jar', 'b.jar']);
    expect(s.blocks).toEqual({ 'a.jar': 'queued', 'b.jar': 'queued' });
  });

  it('jarStarted and jarHashed move a block from queued to hashing to hashed', () => {
    let s = reducer(initialState, { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar'), file('b.jar')] });
    s = reducer(s, { type: 'jarStarted', runId: 1, id: 'a.jar' });
    expect(s.blocks['a.jar']).toBe('hashing');
    expect(s.blocks['b.jar']).toBe('queued');
    s = reducer(s, { type: 'jarHashed', runId: 1, jar: jar('a.jar') });
    expect(s.blocks['a.jar']).toBe('hashed');
    expect(s.jars).toEqual([jar('a.jar')]);
  });

  it('identified sets env, versions and a release target matching env', () => {
    const versions = [{ version: '1.21.1', type: 'release' as const, date: '', major: false }];
    const s = run([
      { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar')] },
      { type: 'identified', runId: 1, env, versions },
    ]);
    expect(s.env).toEqual(env);
    expect(s.versions).toEqual(versions);
    expect(s.target).toEqual({ minecraft: '1.21.1', loader: 'fabric', channel: 'release' });
  });

  it('resolved enters review and pre-selects only downloadable updates', () => {
    const mods = [
      mod('up.jar', 'update'),
      mod('blocked.jar', 'update', { latest: build('b', { source: 'curseforge', downloadUrl: null }) }),
      mod('cur.jar', 'current'),
      mod('np.jar', 'not_ported'),
      mod('unk.jar', 'unknown'),
    ];
    const s = reviewed(mods);
    expect(s.phase).toBe('review');
    expect(s.mods).toBe(mods);
    expect(s.selected['up.jar']).toBe(true);
    for (const id of ['blocked.jar', 'cur.jar', 'np.jar', 'unk.jar']) expect(s.selected[id] ?? false).toBe(false);
  });

  it('resolved leaves disabled jars unselected, but they can be toggled on', () => {
    const mods = [mod('on.jar', 'update'), mod('off.jar.disabled', 'update')];
    const s = reviewed(mods);
    expect(s.selected['on.jar']).toBe(true);
    expect(s.selected['off.jar.disabled'] ?? false).toBe(false);
    const toggled = reducer(s, { type: 'toggle', id: 'off.jar.disabled' });
    expect(selectUpdatePlan(toggled).updates.map((u) => u.jar.id)).toEqual(['on.jar', 'off.jar.disabled']);
  });

  it('targetChanged keeps jars and order, marks every block hashed and starts a new lookup', () => {
    let s = reducer(initialState, { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar'), file('b.jar')] });
    s = reducer(s, { type: 'jarHashed', runId: 1, jar: jar('a.jar') });
    s = reducer(s, { type: 'identified', runId: 1, env, versions: [] });
    s = reducer(s, { type: 'resolved', runId: 1, mods: [mod('a.jar', 'current')], cf: 'disabled', hasBackup: false });
    const target = { minecraft: '1.21.4', loader: 'fabric' as const, channel: 'all' as const };
    const next = reducer(s, { type: 'targetChanged', target });
    expect(next.jars).toBe(s.jars);
    expect(next.order).toBe(s.order);
    expect(next.blocks).toEqual({ 'a.jar': 'hashed', 'b.jar': 'hashed' });
    expect(next.mods).toBeNull();
    expect(next.phase).toBe('scanning');
    expect(next.target).toEqual(target);
    expect(next.runId).toBe(s.runId + 1);
  });

  it('targetChanged and envOverridden are ignored while updating', () => {
    const s = reducer(reviewed([mod('a.jar', 'update')]), { type: 'updateStarted' });
    expect(s.phase).toBe('updating');
    expect(reducer(s, { type: 'targetChanged', target: { minecraft: '1.21.4', loader: 'fabric', channel: 'release' } })).toBe(s);
    expect(reducer(s, { type: 'envOverridden', minecraft: '1.20.1' })).toBe(s);
  });

  it('targetChanged is ignored before a folder is picked and after an update has run', () => {
    const target = { minecraft: '1.21.4', loader: 'fabric' as const, channel: 'release' as const };
    expect(reducer(initialState, { type: 'targetChanged', target })).toBe(initialState);
    const done = run([
      { type: 'updateStarted' },
      { type: 'updateFinished', result: { session: null, changes: [], failed: [] } },
    ], reviewed([mod('a.jar', 'update')]));
    expect(reducer(done, { type: 'targetChanged', target })).toBe(done);
  });

  it('envOverridden replaces the current Minecraft version without starting a lookup', () => {
    const s = reviewed([mod('a.jar', 'update')]);
    const next = reducer(s, { type: 'envOverridden', minecraft: '1.20.1' });
    expect(next.env).toEqual({ ...env, minecraft: '1.20.1' });
    expect(next.runId).toBe(s.runId);
    expect(next.phase).toBe('review');
    expect(next.mods).toBe(s.mods);
    expect(isMigration(next)).toBe(true);
    expect(selectUpdatePlan(next).from).toEqual({ minecraft: '1.20.1', loader: 'fabric' });
  });

  it('toggle, toggleSnapshots, setDisableNotPorted and keep update their fields', () => {
    let s = reviewed([mod('a.jar', 'update')]);
    s = reducer(s, { type: 'toggle', id: 'a.jar' });
    expect(s.selected['a.jar']).toBe(false);
    s = reducer(s, { type: 'toggleSnapshots' });
    expect(s.showSnapshots).toBe(true);
    s = reducer(s, { type: 'setDisableNotPorted', value: false });
    expect(s.disableNotPorted).toBe(false);
    s = reducer(s, { type: 'keep', key: 'modrinth:p', id: 'a.jar' });
    expect(s.keep).toEqual({ 'modrinth:p': 'a.jar' });
  });

  it('tracks progress and failures, then finishes in done', () => {
    let s = reducer(reviewed([mod('a.jar', 'update'), mod('b.jar', 'update')]), { type: 'updateStarted' });
    s = reducer(s, { type: 'progress', runId: 1, p: { jarId: 'a.jar', state: 'downloading' } });
    expect(s.progress['a.jar']).toBe('downloading');
    s = reducer(s, { type: 'progress', runId: 1, p: { jarId: 'b.jar', state: 'failed', error: 'hash_mismatch' } });
    expect(s.failed).toEqual({ 'b.jar': 'hash_mismatch' });
    const result: UpdateResult = {
      session: null,
      changes: [{ action: 'updated', old: 'a.jar', new: 'a-new.jar', source: 'modrinth' }],
      failed: [{ jarId: 'b.jar', error: 'hash_mismatch' }],
    };
    const zip = { blob: new Blob([]), fileName: 'mods-updated.zip' };
    s = reducer(s, { type: 'updateFinished', result, zip });
    expect(s.phase).toBe('done');
    expect(s.result).toBe(result);
    expect(s.zip).toBe(zip);
  });

  it('retryFinished merges into the existing result and stays done', () => {
    const first: UpdateResult = {
      session: null,
      changes: [{ action: 'updated', old: 'a.jar', new: 'a-new.jar', source: 'modrinth' }],
      failed: [{ jarId: 'b.jar', error: 'hash_mismatch' }, { jarId: 'c.jar', error: 'download_failed' }],
    };
    let s = run([
      { type: 'updateStarted' },
      { type: 'progress', runId: 1, p: { jarId: 'b.jar', state: 'failed', error: 'hash_mismatch' } },
      { type: 'progress', runId: 1, p: { jarId: 'c.jar', state: 'failed', error: 'download_failed' } },
      { type: 'updateFinished', result: first },
    ], reviewed([mod('a.jar', 'update'), mod('b.jar', 'update'), mod('c.jar', 'update')]));
    s = reducer(s, { type: 'progress', runId: 1, p: { jarId: 'b.jar', state: 'downloading' } });
    expect(s.failed).toEqual({ 'c.jar': 'download_failed' });
    s = reducer(s, { type: 'progress', runId: 1, p: { jarId: 'b.jar', state: 'done' } });
    s = reducer(s, {
      type: 'retryFinished', runId: 1, id: 'b.jar',
      result: { session: null, changes: [{ action: 'updated', old: 'b.jar', new: 'b-new.jar', source: 'modrinth' }], failed: [] },
    });
    expect(s.phase).toBe('done');
    expect(s.result?.changes.map((c) => c.old)).toEqual(['a.jar', 'b.jar']);
    expect(s.result?.failed).toEqual([{ jarId: 'c.jar', error: 'download_failed' }]);
    expect(s.failed).toEqual({ 'c.jar': 'download_failed' });
  });

  it('drops retry progress and retryFinished tagged with a stale runId', () => {
    const first: UpdateResult = { session: null, changes: [], failed: [{ jarId: 'a.jar', error: 'hash_mismatch' }] };
    const done = run([
      { type: 'updateStarted' },
      { type: 'updateFinished', result: first },
    ], reviewed([mod('a.jar', 'update')]));
    const repicked = reducer(done, { type: 'folderPicked', folder: fakeFolder('other'), files: [file('x.jar')] });
    expect(repicked.runId).toBe(2);
    expect(reducer(repicked, { type: 'progress', runId: 1, p: { jarId: 'a.jar', state: 'done' } })).toBe(repicked);
    const retried = { session: null, changes: [{ action: 'updated' as const, old: 'a.jar', new: 'b.jar', source: 'modrinth' as const }], failed: [] };
    expect(reducer(repicked, { type: 'retryFinished', runId: 1, id: 'a.jar', result: retried })).toBe(repicked);
  });

  it('failed from updating returns to review', () => {
    const s = reducer(reviewed([mod('a.jar', 'update')]), { type: 'updateStarted' });
    const next = reducer(s, { type: 'failed', runId: s.runId, message: 'write error' });
    expect(next.phase).toBe('review');
    expect(next.error).toBe('write error');
  });

  it('folderFailed shows the error without changing phase, and is ignored while updating', () => {
    const scanning = reducer(initialState, { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar')] });
    const s = reducer(scanning, { type: 'folderFailed', message: 'cannot open' });
    expect(s.phase).toBe('scanning');
    expect(s.runId).toBe(scanning.runId);
    expect(s.error).toBe('cannot open');
    const review = reviewed([mod('a.jar', 'update')]);
    expect(reducer(review, { type: 'folderFailed', message: 'x' }).phase).toBe('review');
    const updating = reducer(review, { type: 'updateStarted' });
    expect(reducer(updating, { type: 'folderFailed', message: 'x' })).toBe(updating);
  });

  it('a new folder pick is ignored while updating', () => {
    const s = reducer(reviewed([mod('a.jar', 'update')]), { type: 'updateStarted' });
    expect(reducer(s, { type: 'folderPicked', folder: fakeFolder(), files: [file('x.jar')] })).toBe(s);
    expect(reducer(s, { type: 'reset' })).toBe(s);
  });

  it('updateStarted is only accepted from review', () => {
    expect(reducer(initialState, { type: 'updateStarted' })).toBe(initialState);
  });

  it('failed shows the error and leaves the scan', () => {
    const s = run([
      { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar')] },
      { type: 'failed', runId: 1, message: 'boom' },
    ]);
    expect(s.error).toBe('boom');
    expect(s.phase).toBe('idle');
  });

  it('restored survives the re-scan of the same folder but not a different one', () => {
    const folder = fakeFolder();
    let s = reducer(reviewed([mod('a.jar', 'update')], folder), { type: 'restored', count: 3 });
    expect(s.restored).toBe(3);
    s = reducer(s, { type: 'folderPicked', folder, files: [file('a.jar')] });
    expect(s.restored).toBe(3);
    s = reducer(s, { type: 'folderPicked', folder: fakeFolder(), files: [file('a.jar')] });
    expect(s.restored).toBeNull();
  });

  it('reset returns to the initial state but keeps cf and versions', () => {
    const versions = [{ version: '1.21.1', type: 'release' as const, date: '', major: false }];
    let s = reviewed([mod('a.jar', 'update')]);
    s = reducer(s, { type: 'identified', runId: s.runId, env, versions });
    s = reducer(s, { type: 'cfStatus', cf: 'failed' });
    const next = reducer(s, { type: 'reset' });
    expect(next).toEqual({ ...initialState, runId: s.runId + 1, cf: 'failed', versions });
  });

  it('needsPermission sets its flag', () => {
    expect(reducer(initialState, { type: 'needsPermission', value: true }).needsPermission).toBe(true);
  });
});

describe('selectUpdatePlan', () => {
  const migrate = (s: State) =>
    reducer(s, { type: 'targetChanged', target: { minecraft: '1.21.4', loader: 'fabric', channel: 'release' } });
  /** Re-resolve after a target change so the state is back in review. */
  const migrated = (mods: ResolvedMod[]) => {
    const s = migrate(reviewed(mods));
    return reducer(s, { type: 'resolved', runId: s.runId, mods, cf: 'disabled', hasBackup: false });
  };

  it('includes selected downloadable updates with from = env and to = target', () => {
    const mods = [mod('a.jar', 'update'), mod('b.jar', 'update'), mod('c.jar', 'current')];
    let s = reviewed(mods);
    s = reducer(s, { type: 'toggle', id: 'b.jar' });
    const plan = selectUpdatePlan(s);
    expect(plan.updates).toEqual([{ jar: mods[0].jar, build: mods[0].latest }]);
    expect(plan.disable).toEqual([]);
    expect(plan.from).toEqual({ minecraft: '1.21.1', loader: 'fabric' });
    expect(plan.to).toEqual({ minecraft: '1.21.1', loader: 'fabric' });
  });

  it('never includes an update without a download URL, even if selected', () => {
    const mods = [mod('cf.jar', 'update', { latest: build('x', { source: 'curseforge', downloadUrl: null }) })];
    const s = reducer(reviewed(mods), { type: 'toggle', id: 'cf.jar' });
    expect(selectUpdatePlan(s).updates).toEqual([]);
  });

  it('disables not-ported jars when migrating and disableNotPorted is on (default)', () => {
    const mods = [mod('a.jar', 'update'), mod('np.jar', 'not_ported')];
    const s = migrated(mods);
    expect(isMigration(s)).toBe(true);
    expect(s.disableNotPorted).toBe(true);
    const plan = selectUpdatePlan(s);
    expect(plan.disable).toEqual([mods[1].jar]);
    expect(plan.to).toEqual({ minecraft: '1.21.4', loader: 'fabric' });
    expect(selectUpdatePlan(reducer(s, { type: 'setDisableNotPorted', value: false })).disable).toEqual([]);
  });

  it('does not move an already disabled not-ported jar aside during a migration', () => {
    const mods = [mod('np.jar', 'not_ported'), mod('off.jar.disabled', 'not_ported')];
    expect(selectUpdatePlan(migrated(mods)).disable).toEqual([mods[0].jar]);
  });

  it('never disables not-ported jars when not migrating', () => {
    const s = reviewed([mod('np.jar', 'not_ported')]);
    expect(isMigration(s)).toBe(false);
    expect(selectUpdatePlan(s).disable).toEqual([]);
  });

  it('disables the other jars of a duplicate group once one is kept', () => {
    const dup = { duplicate: true, duplicateKey: 'modrinth:p' };
    const mods = [mod('a.jar', 'update', dup), mod('b.jar', 'update', dup), mod('c.jar', 'current', dup)];
    const s = reducer(reviewed(mods), { type: 'keep', key: 'modrinth:p', id: 'a.jar' });
    const plan = selectUpdatePlan(s);
    expect(plan.disable).toEqual([mods[1].jar, mods[2].jar]);
    expect(plan.updates.map((u) => u.jar.id)).toEqual(['a.jar']);
  });

  it('a duplicate group without a keep entry disables nothing', () => {
    const dup = { duplicate: true, duplicateKey: 'modrinth:p' };
    const s = reviewed([mod('a.jar', 'current', dup), mod('b.jar', 'current', dup)]);
    expect(selectUpdatePlan(s).disable).toEqual([]);
  });

  it('isMigration is false without env or target', () => {
    expect(isMigration(initialState)).toBe(false);
    expect(selectUpdatePlan(initialState)).toMatchObject({ updates: [], disable: [] });
  });
});

describe('selectCounts and filterByTab', () => {
  it('agree for every tab, and all equals mods.length', () => {
    const mods = [
      mod('a.jar', 'update'), mod('b.jar', 'update'), mod('c.jar', 'current'),
      mod('d.jar', 'not_ported'), mod('e.jar', 'unknown'), mod('f.jar', 'unknown'), mod('g.jar', 'unknown'),
    ];
    const counts = selectCounts(reviewed(mods));
    const tabs: Tab[] = ['all', 'updates', 'not-ported', 'current', 'unknown'];
    for (const tab of tabs) expect(counts[tab]).toBe(filterByTab(mods, tab).length);
    expect(counts).toEqual({ all: 7, updates: 2, 'not-ported': 1, current: 1, unknown: 3 });
    expect(filterByTab(mods, 'not-ported')).toEqual([mods[3]]);
  });

  it('counts zero everywhere before mods are resolved', () => {
    expect(selectCounts(initialState)).toEqual({ all: 0, updates: 0, 'not-ported': 0, current: 0, unknown: 0 });
  });
});
