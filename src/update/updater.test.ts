import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { RelPath } from '../files/index.ts';
import type { BuildRef, ScannedJar, SourceId } from '../sources/types.ts';
import { createMemoryFolder } from '../../tests/support/memory-folder.ts';
import { BACKUP_DIR, findLatestBackup, restoreLatest } from './backup.ts';
import {
  DOWNLOAD_HEADERS_TIMEOUT_MS,
  DOWNLOAD_IDLE_TIMEOUT_MS,
  downloadUrlFor,
  downloadVerified,
  runUpdate,
  UpdateFailure,
  type ModProgress,
  type UpdatePlan,
} from './updater.ts';

const from = { minecraft: '1.21.1', loader: 'fabric' } as const;
const to = { minecraft: '1.21.4', loader: 'fabric' } as const;
const now = new Date('2026-10-11T21:04:33.120Z');
const BACKUP = `${BACKUP_DIR}/2026-10-11T21-04-33`;
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

const jar = (fileName: string): ScannedJar => ({
  id: fileName, fileName, size: 0, sha1: '', cfFingerprint: 0, meta: null,
  disabled: fileName.endsWith('.jar.disabled'),
});

function build(fileName: string, body: string, over: Partial<BuildRef> = {}): BuildRef {
  const source: SourceId = over.source ?? 'modrinth';
  const bytes = enc(body);
  const algo = source === 'modrinth' ? 'sha512' : 'sha1';
  return {
    source, id: fileName, versionNumber: '1', fileName,
    downloadUrl:
      source === 'modrinth' ? `https://cdn.modrinth.com/data/x/${fileName}` : '/api/cf/download?fileId=1',
    size: bytes.length,
    hash: { algo, value: createHash(algo).update(bytes).digest('hex') },
    gameVersions: ['1.21.4'], releaseType: 'release', published: '2026-10-01T00:00:00Z',
    changelogUrl: '', requires: [],
    ...over,
  };
}

/** Serves every build's body at its download URL; anything else is a 404. */
function stubFetch(served: Record<string, string>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const body = served[String(input)];
    return body === undefined ? new Response('nope', { status: 404 }) : new Response(enc(body));
  }) as typeof fetch;
}

const noSleep = async () => {};

function serve(...builds: [BuildRef, string][]) {
  return stubFetch(Object.fromEntries(builds.map(([b, body]) => [b.downloadUrl!, body])));
}

/** Splits `body` into `n` roughly equal byte chunks. */
function chunked(body: string, n: number): Uint8Array[] {
  const bytes = enc(body);
  const size = Math.ceil(bytes.length / n);
  return Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.slice(i * size, (i + 1) * size));
}

/**
 * Answers every request with a streamed body: `chunks`, `gapMs` apart. With `stallAfter`, the body
 * stops after that many chunks and never ends (and ignores the abort, like a dead connection).
 */
function streamed(
  chunks: Uint8Array[],
  { gapMs = 0, stallAfter, seen }: { gapMs?: number; stallAfter?: number; seen?: (AbortSignal | null | undefined)[] } = {},
): typeof fetch {
  return (async (_: RequestInfo | URL, init?: RequestInit) => {
    seen?.push(init?.signal);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent === stallAfter) return new Promise<void>(() => {});
        if (sent > 0 && gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
        if (sent === chunks.length) controller.close();
        else controller.enqueue(chunks[sent++]);
      },
    });
    return new Response(body);
  }) as typeof fetch;
}

const topJars = (snap: Record<string, Uint8Array>) =>
  Object.keys(snap).filter((k) => !k.includes('/') && k.endsWith('.jar')).sort();

const pathIs = (path: RelPath, key: string) => path.join('/') === key;

describe('downloadUrlFor', () => {
  const mr = (url: string | null) => build('a.jar', 'x', { downloadUrl: url });
  const cf = (url: string | null) => build('a.jar', 'x', { source: 'curseforge', downloadUrl: url });

  it('accepts the Modrinth CDN and the CurseForge relay', () => {
    expect(downloadUrlFor(mr('https://cdn.modrinth.com/data/x/a.jar'))).toBe(
      'https://cdn.modrinth.com/data/x/a.jar',
    );
    expect(downloadUrlFor(cf('/api/cf/download?fileId=123'))).toBe('/api/cf/download?fileId=123');
  });

  it.each([
    'http://cdn.modrinth.com/data/x/a.jar',
    'https://evil.com/a.jar',
    'https://cdn.modrinth.com.evil.com/a.jar',
    'not a url',
    '/api/cf/download?fileId=123',
  ])('rejects Modrinth URL %s', (url) => {
    expect(() => downloadUrlFor(mr(url))).toThrow(UpdateFailure);
  });

  it.each([
    '/api/cf/download?fileId=1&x=2',
    '/api/cf/download?fileId=0',
    'https://cdn.modrinth.com/data/x/a.jar',
    '//evil.com/api/cf/download?fileId=1',
  ])('rejects CurseForge URL %s', (url) => {
    expect(() => downloadUrlFor(cf(url))).toThrow(UpdateFailure);
  });

  it('rejects a null downloadUrl', () => {
    expect(() => downloadUrlFor(mr(null))).toThrow(UpdateFailure);
    expect(() => downloadUrlFor(cf(null))).toThrow(UpdateFailure);
  });
});

describe('downloadVerified', () => {
  const errorOf = async (p: Promise<unknown>) => {
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpdateFailure);
    return (err as UpdateFailure).error;
  };

  it('returns the bytes when size and SHA-512 match (Modrinth)', async () => {
    const b = build('a.jar', 'hello');
    const blob = await downloadVerified(b, serve([b, 'hello']));
    expect(dec(new Uint8Array(await blob.arrayBuffer()))).toBe('hello');
  });

  it('verifies CurseForge downloads with SHA-1', async () => {
    const b = build('a.jar', 'hello', { source: 'curseforge' });
    const blob = await downloadVerified(b, serve([b, 'hello']));
    expect(blob.size).toBe(5);
  });

  it('maps size and hash mismatches to hash_mismatch', async () => {
    const b = build('a.jar', 'hello');
    expect(await errorOf(downloadVerified(b, serve([b, 'hello!'])))).toBe('hash_mismatch');
    const wrongSize = build('a.jar', 'hello', { size: 6 });
    expect(await errorOf(downloadVerified(wrongSize, serve([wrongSize, 'hello'])))).toBe('hash_mismatch');
    expect(await errorOf(downloadVerified(b, serve([b, 'jello'])))).toBe('hash_mismatch');
  });

  it('rejects a hash algorithm that does not belong to the source', async () => {
    const b = build('a.jar', 'hello', {
      hash: { algo: 'sha1', value: createHash('sha1').update('hello').digest('hex') },
    });
    expect(await errorOf(downloadVerified(b, serve([b, 'hello'])))).toBe('hash_mismatch');
  });

  it('maps HTTP errors, network errors and bad URLs to download_failed', async () => {
    const b = build('a.jar', 'hello');
    expect(await errorOf(downloadVerified(b, stubFetch({})))).toBe('download_failed');
    const offline = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    expect(await errorOf(downloadVerified(b, offline, {}, noSleep))).toBe('download_failed');
    const evil = build('a.jar', 'hello', { downloadUrl: 'https://evil.com/a.jar' });
    expect(await errorOf(downloadVerified(evil, serve([evil, 'hello'])))).toBe('download_failed');
  });

  it('retries a transient network error or 5xx and still verifies the jar', async () => {
    const b = build('a.jar', 'hello');
    const answers = [
      () => { throw new TypeError('Failed to fetch'); },
      () => new Response('', { status: 502 }),
      () => new Response(enc('hello')),
    ];
    const sleeps: number[] = [];
    const flaky = (async () => answers.shift()!()) as typeof fetch;
    const blob = await downloadVerified(b, flaky, {}, async (ms) => void sleeps.push(ms));
    expect(dec(new Uint8Array(await blob.arrayBuffer()))).toBe('hello');
    expect(sleeps).toEqual([2000, 4000]);
  });

  it('does not retry a 404', async () => {
    const b = build('a.jar', 'hello');
    let calls = 0;
    const missing = (async () => { calls++; return new Response('', { status: 404 }); }) as typeof fetch;
    expect(await errorOf(downloadVerified(b, missing, {}, noSleep))).toBe('download_failed');
    expect(calls).toBe(1);
  });

  it('allows 30 s for headers and 30 s between body chunks by default', () => {
    expect(DOWNLOAD_HEADERS_TIMEOUT_MS).toBe(30_000);
    expect(DOWNLOAD_IDLE_TIMEOUT_MS).toBe(30_000);
  });

  it('has no total cap: a slow download that keeps delivering bytes succeeds', async () => {
    const body = 'slow but steady!'.repeat(10); // 10 chunks, 40 ms apart: ~400 ms in all
    const b = build('a.jar', body);
    const started = Date.now();
    const blob = await downloadVerified(b, streamed(chunked(body, 10), { gapMs: 40 }), {
      headersTimeoutMs: 100, idleTimeoutMs: 100,
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    expect(dec(new Uint8Array(await blob.arrayBuffer()))).toBe(body);
  });

  it('fails promptly with download_failed when the headers never arrive', async () => {
    const b = build('a.jar', 'hello');
    const seen: (AbortSignal | null | undefined)[] = [];
    const never = ((_: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.signal);
      return new Promise<Response>(() => {}); // ignores the abort, like a hung connection
    }) as typeof fetch;
    const started = Date.now();
    expect(await errorOf(downloadVerified(b, never, { headersTimeoutMs: 50 }))).toBe('download_failed');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(seen[0]?.aborted).toBe(true);
    expect(seen).toHaveLength(1); // a stall is final, not retried
  });

  it('fails with download_failed and aborts the fetch when the body stalls', async () => {
    const b = build('a.jar', 'hello');
    const seen: (AbortSignal | null | undefined)[] = [];
    const fetchImpl = streamed([enc('he')], { stallAfter: 1, seen });
    const started = Date.now();
    expect(await errorOf(downloadVerified(b, fetchImpl, { idleTimeoutMs: 50 }))).toBe('download_failed');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(seen[0]?.aborted).toBe(true);
  });

  it('leaves no timer running after success or failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const b = build('a.jar', 'hello');
      await downloadVerified(b, streamed(chunked('hello', 2)));
      expect(vi.getTimerCount()).toBe(0);
      expect(await errorOf(downloadVerified(b, stubFetch({})))).toBe('download_failed');
      expect(vi.getTimerCount()).toBe(0);
      expect(await errorOf(downloadVerified(b, serve([b, 'jello'])))).toBe('hash_mismatch');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('runUpdate', () => {
  it('swaps three jars, disables one, and backs everything up', async () => {
    const folder = createMemoryFolder({
      'a-1.jar': 'A1', 'b-1.jar': 'B1', 'c-1.jar': 'C1', 'd-1.jar': 'D1', 'keep.jar': 'K',
    });
    const a = build('a-2.jar', 'A2');
    const b = build('b-2.jar', 'B2', { source: 'curseforge', downloadUrl: '/api/cf/download?fileId=7' });
    const c = build('c-1.jar', 'C2'); // same file name: overwritten in place
    const plan: UpdatePlan = {
      from, to,
      updates: [
        { jar: jar('a-1.jar'), build: a },
        { jar: jar('b-1.jar'), build: b },
        { jar: jar('c-1.jar'), build: c },
      ],
      disable: [jar('d-1.jar')],
    };
    const events: ModProgress[] = [];
    const result = await runUpdate(plan, {
      folder, fetch: serve([a, 'A2'], [b, 'B2'], [c, 'C2']), now: () => now,
      onProgress: (p) => events.push(p),
    });

    expect(result.failed).toEqual([]);
    const snap = folder.snapshot();
    expect(topJars(snap)).toEqual(['a-2.jar', 'b-2.jar', 'c-1.jar', 'keep.jar']);
    expect(dec(snap['a-2.jar'])).toBe('A2');
    expect(dec(snap['b-2.jar'])).toBe('B2');
    expect(dec(snap['c-1.jar'])).toBe('C2');
    expect(dec(snap[`${BACKUP}/a-1.jar`])).toBe('A1');
    expect(dec(snap[`${BACKUP}/b-1.jar`])).toBe('B1');
    expect(dec(snap[`${BACKUP}/c-1.jar`])).toBe('C1');
    expect(dec(snap[`${BACKUP}/d-1.jar`])).toBe('D1');

    const manifest = JSON.parse(dec(snap[`${BACKUP}/manifest.json`]));
    expect(manifest.changes).toHaveLength(4);
    expect(manifest.changes).toEqual(expect.arrayContaining([
      { action: 'updated', old: 'a-1.jar', new: 'a-2.jar', source: 'modrinth' },
      { action: 'updated', old: 'b-1.jar', new: 'b-2.jar', source: 'curseforge' },
      { action: 'updated', old: 'c-1.jar', new: 'c-1.jar', source: 'modrinth' },
      { action: 'disabled', old: 'd-1.jar', new: null, source: null },
    ]));
    expect(result.changes).toEqual(expect.arrayContaining(manifest.changes));
    expect(result.changes).toHaveLength(4);
    expect(result.session?.dir).toEqual([BACKUP_DIR, '2026-10-11T21-04-33']);

    for (const id of ['a-1.jar', 'b-1.jar', 'c-1.jar']) {
      expect(events.filter((e) => e.jarId === id).map((e) => e.state)).toEqual(['downloading', 'done']);
    }
    expect(events.filter((e) => e.jarId === 'd-1.jar').map((e) => e.state)).toEqual(['done']);
  });

  it.each([
    ['size', { size: 3 }, 'B2'], // declared size is wrong, hash of the bytes is right
    ['hash', {}, 'X2'],
  ])('fails only the row with a %s mismatch', async (_, over: Partial<BuildRef>, served) => {
    const folder = createMemoryFolder({ 'a-1.jar': 'A1', 'b-1.jar': 'B1', 'c-1.jar': 'C1' });
    const a = build('a-2.jar', 'A2');
    const b = build('b-2.jar', 'B2', over);
    const c = build('c-2.jar', 'C2');
    const events: ModProgress[] = [];
    const result = await runUpdate(
      {
        from, to, disable: [],
        updates: [
          { jar: jar('a-1.jar'), build: a },
          { jar: jar('b-1.jar'), build: b },
          { jar: jar('c-1.jar'), build: c },
        ],
      },
      { folder, fetch: serve([a, 'A2'], [b, served], [c, 'C2']), now: () => now, onProgress: (p) => events.push(p) },
    );
    expect(result.failed).toEqual([{ jarId: 'b-1.jar', error: 'hash_mismatch' }]);
    expect(events.filter((e) => e.jarId === 'b-1.jar')).toEqual([
      { jarId: 'b-1.jar', state: 'downloading' },
      { jarId: 'b-1.jar', state: 'failed', error: 'hash_mismatch' },
    ]);
    const snap = folder.snapshot();
    expect(topJars(snap)).toEqual(['a-2.jar', 'b-1.jar', 'c-2.jar']);
    expect(dec(snap['b-1.jar'])).toBe('B1');
    expect(snap[`${BACKUP}/b-1.jar`]).toBeUndefined();
    expect(result.changes.map((c) => c.old).sort()).toEqual(['a-1.jar', 'c-1.jar']);
  });

  it('fails only the row whose download stalls', async () => {
    const folder = createMemoryFolder({ 'a-1.jar': 'A1', 'b-1.jar': 'B1', 'c-1.jar': 'C1' });
    const a = build('a-2.jar', 'A2');
    const b = build('b-2.jar', 'B2');
    const c = build('c-2.jar', 'C2');
    const healthy = serve([a, 'A2'], [c, 'C2']);
    const stalling = streamed([enc('B')], { stallAfter: 1 });
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) =>
      (String(input) === b.downloadUrl ? stalling : healthy)(input, init)) as typeof fetch;
    const result = await runUpdate(
      {
        from, to, disable: [],
        updates: [
          { jar: jar('a-1.jar'), build: a },
          { jar: jar('b-1.jar'), build: b },
          { jar: jar('c-1.jar'), build: c },
        ],
      },
      { folder, fetch: fetchImpl, now: () => now, timeouts: { idleTimeoutMs: 50 } },
    );
    expect(result.failed).toEqual([{ jarId: 'b-1.jar', error: 'download_failed' }]);
    const snap = folder.snapshot();
    expect(topJars(snap)).toEqual(['a-2.jar', 'b-1.jar', 'c-2.jar']);
    expect(dec(snap['b-1.jar'])).toBe('B1');
    expect(snap[`${BACKUP}/b-1.jar`]).toBeUndefined();
  });

  describe('fault injection (spec §8)', () => {
    const original = { 'old.jar': 'OLD', 'other.jar': 'O' };
    const steps: [string, (op: string, path: RelPath) => boolean, boolean, string][] = [
      ['1: download throws', () => false, true, 'download_failed'],
      ['2: backup write fails', (op, p) => op === 'write' && p[0] === BACKUP_DIR, false, 'write_failed'],
      ['3: new-jar write fails', (op, p) => op === 'write' && pathIs(p, 'new.jar'), false, 'write_failed'],
      ['4: old-jar remove fails', (op, p) => op === 'remove' && pathIs(p, 'old.jar'), false, 'write_failed'],
    ];

    it.each(steps)('step %s: the old jar survives and restore works', async (_, failOn, fetchThrows, error) => {
      const folder = createMemoryFolder(original, { failOn });
      const b = build('new.jar', 'NEW');
      const fetchImpl = fetchThrows
        ? ((async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch)
        : serve([b, 'NEW']);
      const result = await runUpdate(
        { from, to, updates: [{ jar: jar('old.jar'), build: b }], disable: [] },
        { folder, fetch: fetchImpl, now: () => now, sleep: noSleep },
      );
      expect(result.failed).toEqual([{ jarId: 'old.jar', error }]);

      const snap = folder.snapshot();
      const survivor = snap['old.jar'] ?? snap[`${BACKUP}/old.jar`];
      expect(dec(survivor)).toBe('OLD');

      // Restore with a healthy folder over the same bytes.
      const healthy = createMemoryFolder(snap);
      await restoreLatest(healthy);
      const after = healthy.snapshot();
      expect(topJars(after)).toEqual(['old.jar', 'other.jar']);
      expect(dec(after['old.jar'])).toBe('OLD');
    });
  });

  it('records every mod that reached step 2 when a later write fails (Review Focus 4)', async () => {
    const folder = createMemoryFolder(
      { 'a-1.jar': 'A1', 'b-1.jar': 'B1', 'c-1.jar': 'C1' },
      { failOn: (op, p) => op === 'write' && pathIs(p, 'c-2.jar') },
    );
    const builds = ['a', 'b', 'c'].map((x) => build(`${x}-2.jar`, `${x.toUpperCase()}2`));
    const result = await runUpdate(
      {
        from, to, disable: [],
        updates: builds.map((b, i) => ({ jar: jar(`${'abc'[i]}-1.jar`), build: b })),
      },
      { folder, fetch: serve(...builds.map((b, i) => [b, `${'ABC'[i]}2`] as [BuildRef, string])), now: () => now },
    );
    expect(result.failed).toEqual([{ jarId: 'c-1.jar', error: 'write_failed' }]);

    const latest = await findLatestBackup(folder);
    expect(latest?.manifest.changes.map((c) => c.old).sort()).toEqual(['a-1.jar', 'b-1.jar', 'c-1.jar']);
    expect(result.changes.map((c) => c.old).sort()).toEqual(['a-1.jar', 'b-1.jar', 'c-1.jar']);

    await restoreLatest(folder);
    const snap = folder.snapshot();
    expect(topJars(snap)).toEqual(['a-1.jar', 'b-1.jar', 'c-1.jar']);
    expect(['a-1.jar', 'b-1.jar', 'c-1.jar'].map((k) => dec(snap[k]))).toEqual(['A1', 'B1', 'C1']);
  });

  it.each([
    ['an exact match', 'b-1.jar'],
    ['a case-insensitive match', 'B-1.JAR'],
  ])('fails with name_conflict when the new name is %s for another jar (Review Focus 5)', async (_, name) => {
    const folder = createMemoryFolder({ 'a-1.jar': 'A1', 'b-1.jar': 'B1' });
    const before = folder.snapshot();
    const b = build(name, 'A2');
    let fetched = 0;
    const result = await runUpdate(
      { from, to, updates: [{ jar: jar('a-1.jar'), build: b }], disable: [] },
      { folder, fetch: (async (...args: Parameters<typeof fetch>) => { fetched++; return serve([b, 'A2'])(...args); }) as typeof fetch, now: () => now },
    );
    expect(result.failed).toEqual([{ jarId: 'a-1.jar', error: 'name_conflict' }]);
    expect(fetched).toBe(0);
    expect(folder.snapshot()).toEqual(before);
  });

  it('fails the second of two updates that want the same new name', async () => {
    const folder = createMemoryFolder({ 'a-1.jar': 'A1', 'a-old.jar': 'A0' });
    const b1 = build('a-2.jar', 'A2');
    const result = await runUpdate(
      {
        from, to, disable: [],
        updates: [{ jar: jar('a-1.jar'), build: b1 }, { jar: jar('a-old.jar'), build: b1 }],
      },
      { folder, fetch: serve([b1, 'A2']), now: () => now },
    );
    expect(result.failed).toEqual([{ jarId: 'a-old.jar', error: 'name_conflict' }]);
    expect(dec(folder.snapshot()['a-old.jar'])).toBe('A0');
  });

  it.each([
    ['the backup folder', '.lattice-backup'],
    ['a case variant of the backup folder', '.LATTICE-BACKUP'],
    ['a nested path', 'sub/x.jar'],
    ['a parent path', '../x.jar'],
    ['a backslash path', 'sub\\x.jar'],
    ['a name with a control character', 'x\u0000.jar'],
    ['a non-jar name', 'x.jar.disabled'],
    ['a dot-file jar', '.x.jar'],
    ['an existing subfolder', 'stuff.jar'],
    ['an existing subfolder in different case', 'STUFF.jar'],
  ])('fails with name_conflict when the upstream name is %s', async (_, name) => {
    const folder = createMemoryFolder({
      'a-1.jar': 'A1',
      [`${BACKUP_DIR}/2026-10-01T10-00-00/a-0.jar`]: 'A0',
      'stuff.jar/readme.txt': 'r',
    });
    const before = folder.snapshot();
    const b = build(name, 'A2', { downloadUrl: 'https://cdn.modrinth.com/data/x/a-2.jar' });
    let fetched = 0;
    const result = await runUpdate(
      { from, to, updates: [{ jar: jar('a-1.jar'), build: b }], disable: [] },
      { folder, fetch: (async () => { fetched++; return new Response(enc('A2')); }) as typeof fetch, now: () => now },
    );
    expect(result.failed).toEqual([{ jarId: 'a-1.jar', error: 'name_conflict' }]);
    expect(fetched).toBe(0);
    expect(folder.snapshot()).toEqual(before);
  });

  it('removes a partial new jar after a failed write, so Retry succeeds (step 3)', async () => {
    const inner = createMemoryFolder({ 'old.jar': 'OLD', 'other.jar': 'O' });
    let broken = true;
    // Like fs-access: the file is created empty before the write itself fails.
    const folder = {
      ...inner,
      async write(p: RelPath, data: Blob) {
        if (broken && pathIs(p, 'new.jar')) {
          await inner.write(p, new Blob([]));
          throw new Error('disk full');
        }
        return inner.write(p, data);
      },
    };
    const b = build('new.jar', 'NEW');
    const plan: UpdatePlan = { from, to, updates: [{ jar: jar('old.jar'), build: b }], disable: [] };

    const first = await runUpdate(plan, { folder, fetch: serve([b, 'NEW']), now: () => now });
    expect(first.failed).toEqual([{ jarId: 'old.jar', error: 'write_failed' }]);
    expect(topJars(inner.snapshot())).toEqual(['old.jar', 'other.jar']);
    expect(dec(inner.snapshot()['old.jar'])).toBe('OLD');

    broken = false;
    const retry = await runUpdate(plan, { folder, fetch: serve([b, 'NEW']), now: () => now }, first.session!);
    expect(retry.failed).toEqual([]);
    const snap = inner.snapshot();
    expect(topJars(snap)).toEqual(['new.jar', 'other.jar']);
    expect(dec(snap['new.jar'])).toBe('NEW');
    expect(dec(snap[`${BACKUP}/old.jar`])).toBe('OLD');
  });

  it('removes the new jar when the old one cannot be removed, so Retry succeeds (step 4)', async () => {
    let broken = true;
    const folder = createMemoryFolder(
      { 'old.jar': 'OLD', 'other.jar': 'O' },
      { failOn: (op, p) => broken && op === 'remove' && pathIs(p, 'old.jar') },
    );
    const b = build('new.jar', 'NEW');
    const plan: UpdatePlan = { from, to, updates: [{ jar: jar('old.jar'), build: b }], disable: [] };

    const first = await runUpdate(plan, { folder, fetch: serve([b, 'NEW']), now: () => now });
    expect(first.failed).toEqual([{ jarId: 'old.jar', error: 'write_failed' }]);
    expect(first.changes).toHaveLength(1);
    expect(topJars(folder.snapshot())).toEqual(['old.jar', 'other.jar']);

    broken = false;
    const retry = await runUpdate(plan, { folder, fetch: serve([b, 'NEW']), now: () => now }, first.session!);
    expect(retry.failed).toEqual([]);
    expect(topJars(folder.snapshot())).toEqual(['new.jar', 'other.jar']);
    expect(dec(folder.snapshot()['new.jar'])).toBe('NEW');
  });

  it('removes the old name after a case-only rename on a case-sensitive folder', async () => {
    const folder = createMemoryFolder({ 'mod.jar': 'M1' });
    const b = build('Mod.jar', 'M2');
    const result = await runUpdate(
      { from, to, updates: [{ jar: jar('mod.jar'), build: b }], disable: [] },
      { folder, fetch: serve([b, 'M2']), now: () => now },
    );
    expect(result.failed).toEqual([]);
    const snap = folder.snapshot();
    expect(topJars(snap)).toEqual(['Mod.jar']);
    expect(dec(snap['Mod.jar'])).toBe('M2');
    expect(dec(snap[`${BACKUP}/mod.jar`])).toBe('M1');
  });

  it('keeps the only file after a case-only rename on a case-insensitive folder', async () => {
    const inner = createMemoryFolder({ 'mod.jar': 'M1' });
    // Top-level names resolve case-insensitively, like Windows and macOS.
    const resolve = async (p: RelPath): Promise<RelPath> => {
      if (p.length !== 1) return p;
      const hit = (await inner.list([])).find((e) => e.name.toLowerCase() === p[0].toLowerCase());
      return hit ? [hit.name] : p;
    };
    const removed: string[] = [];
    const folder = {
      ...inner,
      read: async (p: RelPath) => inner.read(await resolve(p)),
      write: async (p: RelPath, d: Blob) => inner.write(await resolve(p), d),
      remove: async (p: RelPath) => {
        removed.push(p.join('/'));
        return inner.remove(await resolve(p));
      },
    };
    const b = build('Mod.jar', 'M2');
    const result = await runUpdate(
      { from, to, updates: [{ jar: jar('mod.jar'), build: b }], disable: [] },
      { folder, fetch: serve([b, 'M2']), now: () => now },
    );
    expect(result.failed).toEqual([]);
    expect(removed).toEqual([]);
    const snap = inner.snapshot();
    expect(topJars(snap)).toEqual(['mod.jar']);
    expect(dec(snap['mod.jar'])).toBe('M2');
    expect(dec(snap[`${BACKUP}/mod.jar`])).toBe('M1');
  });

  it('Retry after a failed case-only rename keeps the original in the backup, so Restore returns it', async () => {
    const inner = createMemoryFolder({ 'mod.jar': 'M1' });
    // Case-insensitive top-level names (Windows/macOS), and the post-write listing fails once.
    const resolve = async (p: RelPath): Promise<RelPath> => {
      if (p.length !== 1) return p;
      const hit = (await inner.list([])).find((e) => e.name.toLowerCase() === p[0].toLowerCase());
      return hit ? [hit.name] : p;
    };
    let lists = 0;
    const folder = {
      ...inner,
      read: async (p: RelPath) => inner.read(await resolve(p)),
      write: async (p: RelPath, d: Blob) => inner.write(await resolve(p), d),
      remove: async (p: RelPath) => inner.remove(await resolve(p)),
      list: async (p: RelPath) => {
        if (p.length === 0 && ++lists === 2) throw new Error('injected');
        return inner.list(p);
      },
    };
    const b = build('Mod.jar', 'M2');
    const plan: UpdatePlan = { from, to, updates: [{ jar: jar('mod.jar'), build: b }], disable: [] };
    const first = await runUpdate(plan, { folder, fetch: serve([b, 'M2']), now: () => now });
    expect(first.failed).toEqual([{ jarId: 'mod.jar', error: 'write_failed' }]);
    // The write went through: the only jar already holds the new bytes.
    expect(dec(inner.snapshot()['mod.jar'])).toBe('M2');

    const retry = await runUpdate(plan, { folder, fetch: serve([b, 'M2']), now: () => now }, first.session!);
    expect(retry.failed).toEqual([]);
    expect(dec(inner.snapshot()[`${BACKUP}/mod.jar`])).toBe('M1');

    expect(await restoreLatest(folder)).not.toBeNull();
    const snap = inner.snapshot();
    expect(topJars(snap)).toEqual(['mod.jar']);
    expect(dec(snap['mod.jar'])).toBe('M1');
  });

  it('backs up both A.jar and a.jar on a case-sensitive folder, so Restore returns both', async () => {
    const folder = createMemoryFolder({ 'A.jar': 'UPPER', 'a.jar': 'lower' });
    const b = build('a-2.jar', 'lower 2');
    const result = await runUpdate(
      { from, to, updates: [{ jar: jar('a.jar'), build: b }], disable: [jar('A.jar')] },
      { folder, fetch: serve([b, 'lower 2']), now: () => now },
    );
    expect(result.failed).toEqual([]);
    const snap = folder.snapshot();
    expect(topJars(snap)).toEqual(['a-2.jar']);
    expect(dec(snap[`${BACKUP}/A.jar`])).toBe('UPPER');
    expect(dec(snap[`${BACKUP}/a.jar`])).toBe('lower');

    expect(await restoreLatest(folder)).toEqual({ restored: 2 });
    const after = folder.snapshot();
    expect(topJars(after)).toEqual(['A.jar', 'a.jar']);
    expect(dec(after['A.jar'])).toBe('UPPER');
    expect(dec(after['a.jar'])).toBe('lower');
  });

  it('runs at most 6 downloads at once by default', async () => {
    const files: Record<string, string> = {};
    const updates = Array.from({ length: 10 }, (_, i) => {
      files[`m${i}-1.jar`] = 'old';
      return { jar: jar(`m${i}-1.jar`), build: build(`m${i}-2.jar`, 'new') };
    });
    let inFlight = 0;
    let max = 0;
    const slowFetch = (async () => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return new Response(enc('new'));
    }) as typeof fetch;
    const result = await runUpdate(
      { from, to, updates, disable: [] },
      { folder: createMemoryFolder(files), fetch: slowFetch, now: () => now },
    );
    expect(result.failed).toEqual([]);
    expect(max).toBe(6);
  });

  it('appends to the same backup folder when given a previous session (Retry)', async () => {
    const folder = createMemoryFolder({ 'a-1.jar': 'A1', 'b-1.jar': 'B1' });
    const a = build('a-2.jar', 'A2');
    const b = build('b-2.jar', 'B2');
    const first = await runUpdate(
      {
        from, to, disable: [],
        updates: [{ jar: jar('a-1.jar'), build: a }, { jar: jar('b-1.jar'), build: b }],
      },
      { folder, fetch: serve([a, 'A2']), now: () => now },
    );
    expect(first.failed).toEqual([{ jarId: 'b-1.jar', error: 'download_failed' }]);

    const retry = await runUpdate(
      { from, to, disable: [], updates: [{ jar: jar('b-1.jar'), build: b }] },
      { folder, fetch: serve([b, 'B2']), now: () => new Date('2026-10-11T22:00:00Z') },
      first.session!,
    );
    expect(retry.failed).toEqual([]);
    expect(retry.session).toBe(first.session);
    expect(retry.changes).toEqual([{ action: 'updated', old: 'b-1.jar', new: 'b-2.jar', source: 'modrinth' }]);

    const snap = folder.snapshot();
    expect(Object.keys(snap).filter((k) => k.startsWith(BACKUP_DIR + '/') && k.endsWith('manifest.json')))
      .toEqual([`${BACKUP}/manifest.json`]);
    const manifest = JSON.parse(dec(snap[`${BACKUP}/manifest.json`]));
    expect(manifest.changes.map((c: { old: string }) => c.old)).toEqual(['a-1.jar', 'b-1.jar']);
    expect(topJars(snap)).toEqual(['a-2.jar', 'b-2.jar']);
  });

  it('updates a kept duplicate to the name of the duplicate it disables', async () => {
    const folder = createMemoryFolder({ 'sodium-0.5.jar': 'S5', 'sodium-0.6.jar': 'S6 old' });
    const b = build('Sodium-0.6.jar', 'S6 new');
    const result = await runUpdate(
      { from, to, updates: [{ jar: jar('sodium-0.5.jar'), build: b }], disable: [jar('sodium-0.6.jar')] },
      { folder, fetch: serve([b, 'S6 new']), now: () => now },
    );
    expect(result.failed).toEqual([]);
    const snap = folder.snapshot();
    expect(topJars(snap)).toEqual(['Sodium-0.6.jar']);
    expect(dec(snap['Sodium-0.6.jar'])).toBe('S6 new');
    expect(dec(snap[`${BACKUP}/sodium-0.5.jar`])).toBe('S5');
    expect(dec(snap[`${BACKUP}/sodium-0.6.jar`])).toBe('S6 old');
  });

  it('fails the update instead of overwriting a jar whose disable failed', async () => {
    const folder = createMemoryFolder(
      { 'sodium-0.5.jar': 'S5', 'sodium-0.6.jar': 'S6 old' },
      { failOn: (op, p) => op === 'write' && pathIs(p, `${BACKUP}/sodium-0.6.jar`) },
    );
    const b = build('sodium-0.6.jar', 'S6 new');
    const result = await runUpdate(
      { from, to, updates: [{ jar: jar('sodium-0.5.jar'), build: b }], disable: [jar('sodium-0.6.jar')] },
      { folder, fetch: serve([b, 'S6 new']), now: () => now },
    );
    expect(result.failed).toEqual(expect.arrayContaining([
      { jarId: 'sodium-0.6.jar', error: 'write_failed' },
      { jarId: 'sodium-0.5.jar', error: 'name_conflict' },
    ]));
    const snap = folder.snapshot();
    expect(dec(snap['sodium-0.5.jar'])).toBe('S5');
    expect(dec(snap['sodium-0.6.jar'])).toBe('S6 old');
  });

  it('reports disable failures as write_failed', async () => {
    const folder = createMemoryFolder(
      { 'd.jar': 'D' },
      { failOn: (op, p) => op === 'remove' && pathIs(p, 'd.jar') },
    );
    const events: ModProgress[] = [];
    const result = await runUpdate(
      { from, to, updates: [], disable: [jar('d.jar')] },
      { folder, now: () => now, onProgress: (p) => events.push(p) },
    );
    expect(result.failed).toEqual([{ jarId: 'd.jar', error: 'write_failed' }]);
    expect(events).toEqual([{ jarId: 'd.jar', state: 'failed', error: 'write_failed' }]);
    expect(dec(folder.snapshot()['d.jar'])).toBe('D');
  });
});

describe('disabled jars (.jar.disabled)', () => {
  const tops = (snap: Record<string, Uint8Array>) => Object.keys(snap).filter((k) => !k.includes('/')).sort();
  const update = (folder: ReturnType<typeof createMemoryFolder>, oldName: string, b: BuildRef, body = 'M2') =>
    runUpdate({ from, to, updates: [{ jar: jar(oldName), build: b }], disable: [] }, { folder, fetch: serve([b, body]), now: () => now });

  it('keeps an updated jar disabled, and restore brings back the old disabled jar', async () => {
    const folder = createMemoryFolder({ 'mod-1.jar.disabled': 'M1', 'other.jar': 'O' });
    const result = await update(folder, 'mod-1.jar.disabled', build('mod-2.jar', 'M2'));
    expect(result.failed).toEqual([]);
    expect(result.changes).toEqual([
      { action: 'updated', old: 'mod-1.jar.disabled', new: 'mod-2.jar.disabled', source: 'modrinth' },
    ]);
    let snap = folder.snapshot();
    expect(tops(snap)).toEqual(['mod-2.jar.disabled', 'other.jar']);
    expect(dec(snap['mod-2.jar.disabled'])).toBe('M2');
    expect(dec(snap[`${BACKUP}/mod-1.jar.disabled`])).toBe('M1');

    await restoreLatest(folder);
    snap = folder.snapshot();
    expect(tops(snap)).toEqual(['mod-1.jar.disabled', 'other.jar']);
    expect(dec(snap['mod-1.jar.disabled'])).toBe('M1');
  });

  it('overwrites in place when the disabled name does not change', async () => {
    const folder = createMemoryFolder({ 'mod.jar.disabled': 'M1' });
    const result = await update(folder, 'mod.jar.disabled', build('mod.jar', 'M2'));
    expect(result.failed).toEqual([]);
    expect(tops(folder.snapshot())).toEqual(['mod.jar.disabled']);
    await restoreLatest(folder);
    expect(dec(folder.snapshot()['mod.jar.disabled'])).toBe('M1');
  });

  it.each([
    ['a disabled update whose new name exists enabled', { 'mod-1.jar.disabled': 'M1', 'mod-2.jar': 'X' }, 'mod-1.jar.disabled'],
    ['an enabled update whose new name exists disabled', { 'mod-1.jar': 'M1', 'mod-2.jar.disabled': 'X' }, 'mod-1.jar'],
    ['a case-insensitive match of the other form', { 'mod-1.jar': 'M1', 'MOD-2.JAR.DISABLED': 'X' }, 'mod-1.jar'],
  ])('fails with name_conflict for %s', async (_, files, oldName) => {
    const folder = createMemoryFolder(files);
    const before = folder.snapshot();
    const result = await update(folder, oldName, build('mod-2.jar', 'M2'));
    expect(result.failed).toEqual([{ jarId: oldName, error: 'name_conflict' }]);
    expect(folder.snapshot()).toEqual(before);
  });

  it('two updates may not take the enabled and disabled form of one name', async () => {
    const folder = createMemoryFolder({ 'a-1.jar': 'A1', 'b-1.jar.disabled': 'B1' });
    const [a, b] = [build('x.jar', 'X1'), build('x.jar', 'X2', { id: 'x-other' })];
    const result = await runUpdate(
      { from, to, disable: [], updates: [{ jar: jar('a-1.jar'), build: a }, { jar: jar('b-1.jar.disabled'), build: b }] },
      { folder, fetch: serve([a, 'X1']), now: () => now },
    );
    expect(result.failed).toEqual([{ jarId: 'b-1.jar.disabled', error: 'name_conflict' }]);
  });

  it('rejects an upstream name that is already disabled', async () => {
    const folder = createMemoryFolder({ 'mod-1.jar': 'M1' });
    const result = await update(folder, 'mod-1.jar', build('mod-2.jar.disabled', 'M2'));
    expect(result.failed).toEqual([{ jarId: 'mod-1.jar', error: 'name_conflict' }]);
  });
});
