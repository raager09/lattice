import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { BuildRef, ScannedJar, SourceId } from '../sources/types.ts';
import type { ModProgress, UpdatePlan } from '../update/updater.ts';
import { buildUpdatedZip } from './fallback.ts';

const from = { minecraft: '1.21.1', loader: 'fabric' } as const;
const to = { minecraft: '1.21.4', loader: 'fabric' } as const;
const now = () => new Date('2026-10-11T21:04:33.120Z');
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

const file = (name: string, body: string) => new File([body], name);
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
    downloadUrl: source === 'modrinth' ? `https://cdn.modrinth.com/data/x/${fileName}` : '/api/cf/download?fileId=1',
    size: bytes.length,
    hash: { algo, value: createHash(algo).update(bytes).digest('hex') },
    gameVersions: ['1.21.4'], releaseType: 'release', published: '2026-10-01T00:00:00Z',
    changelogUrl: '', requires: [],
    ...over,
  };
}

function serve(...builds: [BuildRef, string][]): typeof fetch {
  const served = Object.fromEntries(builds.map(([b, body]) => [b.downloadUrl!, body]));
  return (async (input: RequestInfo | URL) => {
    const body = served[String(input)];
    return body === undefined ? new Response('nope', { status: 404 }) : new Response(enc(body));
  }) as typeof fetch;
}

const unzip = async (zip: Blob) => unzipSync(new Uint8Array(await zip.arrayBuffer()));

describe('buildUpdatedZip', () => {
  it('zips unchanged + new jars + CHANGES.txt, dropping replaced and disabled jars', async () => {
    const files = [
      file('sodium-0.6.0.jar', 'old-sodium'),
      file('lithium-0.13.0.jar', 'old-lithium'),
      file('continuity-3.0.0.jar', 'old-continuity'),
      file('iris-1.jar', 'iris-bytes'),
    ];
    const sodium = build('sodium-0.6.5.jar', 'new-sodium');
    const lithium = build('lithium-0.14.0.jar', 'lithium-corrupt', { hash: { algo: 'sha512', value: 'bad' } });
    const plan: UpdatePlan = {
      from, to,
      updates: [{ jar: jar('sodium-0.6.0.jar'), build: sodium }, { jar: jar('lithium-0.13.0.jar'), build: lithium }],
      disable: [jar('continuity-3.0.0.jar')],
    };
    const progress: ModProgress[] = [];
    const { zip, fileName, result } = await buildUpdatedZip(plan, files, {
      fetch: serve([sodium, 'new-sodium'], [lithium, 'lithium-corrupt']),
      onProgress: (p) => progress.push(p),
      now,
    });

    expect(zip.type).toBe('application/zip');
    expect(fileName).toBe('mods-updated-2026-10-11T21-04-33.zip');
    const entries = await unzip(zip);
    expect(Object.keys(entries)).toEqual(['lithium-0.13.0.jar', 'iris-1.jar', 'sodium-0.6.5.jar', 'CHANGES.txt']);
    expect(dec(entries['iris-1.jar']!)).toBe('iris-bytes');
    expect(dec(entries['lithium-0.13.0.jar']!)).toBe('old-lithium');
    expect(dec(entries['sodium-0.6.5.jar']!)).toBe('new-sodium');
    expect(dec(entries['CHANGES.txt']!)).toBe(
      'Updated sodium-0.6.0.jar → sodium-0.6.5.jar (Modrinth)\n' +
        'Disabled continuity-3.0.0.jar\n' +
        'Failed lithium-0.13.0.jar: hash mismatch (kept old version)\n',
    );
    expect(result.session).toBeNull();
    expect(result.changes).toEqual([
      { action: 'updated', old: 'sodium-0.6.0.jar', new: 'sodium-0.6.5.jar', source: 'modrinth' },
      { action: 'disabled', old: 'continuity-3.0.0.jar', new: null, source: null },
    ]);
    expect(result.failed).toEqual([{ jarId: 'lithium-0.13.0.jar', error: 'hash_mismatch' }]);
    expect(progress).toContainEqual({ jarId: 'sodium-0.6.0.jar', state: 'downloading' });
    expect(progress).toContainEqual({ jarId: 'sodium-0.6.0.jar', state: 'done' });
    expect(progress).toContainEqual({ jarId: 'continuity-3.0.0.jar', state: 'done' });
    expect(progress).toContainEqual({ jarId: 'lithium-0.13.0.jar', state: 'failed', error: 'hash_mismatch' });
  });

  it('keeps an updated disabled jar disabled in the zip', async () => {
    const b = build('mod-2.jar', 'M2');
    const plan: UpdatePlan = { from, to, updates: [{ jar: jar('mod-1.jar.disabled'), build: b }], disable: [] };
    const { zip, result } = await buildUpdatedZip(plan, [file('mod-1.jar.disabled', 'M1'), file('o.jar', 'O')], {
      fetch: serve([b, 'M2']),
    });
    expect(result.changes).toEqual([{ action: 'updated', old: 'mod-1.jar.disabled', new: 'mod-2.jar.disabled', source: 'modrinth' }]);
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual(['CHANGES.txt', 'mod-2.jar.disabled', 'o.jar']);
  });

  it('keeps the old jar when the download fails', async () => {
    const b = build('a-2.jar', 'new');
    const { zip, result } = await buildUpdatedZip(
      { from, to, updates: [{ jar: jar('a-1.jar'), build: b }], disable: [] },
      [file('a-1.jar', 'old')],
      { fetch: serve(), now },
    );
    const entries = await unzip(zip);
    expect(Object.keys(entries)).toEqual(['a-1.jar', 'CHANGES.txt']);
    expect(dec(entries['CHANGES.txt']!)).toBe('Failed a-1.jar: download failed (kept old version)\n');
    expect(result.failed).toEqual([{ jarId: 'a-1.jar', error: 'download_failed' }]);
  });

  it('keeps the old jar when the download stalls mid-body', async () => {
    const b = build('a-2.jar', 'new');
    const stalling = (async () =>
      new Response(new ReadableStream<Uint8Array>({
        start: (c) => c.enqueue(enc('n')),
        pull: () => new Promise<void>(() => {}), // no more bytes, ever
      }))) as typeof fetch;
    const { zip, result } = await buildUpdatedZip(
      { from, to, updates: [{ jar: jar('a-1.jar'), build: b }], disable: [] },
      [file('a-1.jar', 'old')],
      { fetch: stalling, now, timeouts: { idleTimeoutMs: 50 } },
    );
    expect(result.failed).toEqual([{ jarId: 'a-1.jar', error: 'download_failed' }]);
    const entries = await unzip(zip);
    expect(Object.keys(entries)).toEqual(['a-1.jar', 'CHANGES.txt']);
    expect(dec(entries['a-1.jar']!)).toBe('old');
  });

  it('rejects unsafe or colliding upstream names without downloading', async () => {
    const evil = build('../evil.jar', 'x');
    const clash = build('B.JAR', 'x');
    let calls = 0;
    const counting = (async () => { calls++; return new Response('x'); }) as typeof fetch;
    const { zip, result } = await buildUpdatedZip(
      {
        from, to,
        updates: [{ jar: jar('a.jar'), build: evil }, { jar: jar('c.jar'), build: clash }],
        disable: [],
      },
      [file('a.jar', 'A'), file('b.jar', 'B'), file('c.jar', 'C')],
      { fetch: counting, now },
    );
    expect(calls).toBe(0);
    expect(result.failed.map((f) => f.error)).toEqual(['name_conflict', 'name_conflict']);
    const entries = await unzip(zip);
    expect(Object.keys(entries)).toEqual(['a.jar', 'b.jar', 'c.jar', 'CHANGES.txt']);
    expect(dec(entries['CHANGES.txt']!)).toContain('Failed a.jar: name conflict (kept old version)\n');
  });
});
