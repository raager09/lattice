/// <reference types="node" />
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fabricJar, corruptJar } from '../../tests/fixtures/jars';
import { cfFingerprint } from './murmur2';
import { poolSize } from './pool';
import { scanJar } from './scan-jar';

describe('scanJar', () => {
  it('computes sha1, fingerprint, size and metadata', async () => {
    const jar = await scanJar(new File([fabricJar as Uint8Array<ArrayBuffer>], 'sodium.jar'));
    expect(jar.id).toBe('sodium.jar');
    expect(jar.fileName).toBe('sodium.jar');
    expect(jar.sha1).toBe(createHash('sha1').update(fabricJar).digest('hex'));
    expect(jar.cfFingerprint).toBe(cfFingerprint(fabricJar));
    expect(jar.size).toBe(fabricJar.byteLength);
    expect(jar.meta?.modId).toBe('sodium');
    expect(jar.disabled).toBe(false);
  });

  it('marks a .jar.disabled file disabled and still identifies it', async () => {
    const jar = await scanJar(new File([fabricJar as Uint8Array<ArrayBuffer>], 'sodium.jar.disabled'));
    expect(jar.disabled).toBe(true);
    expect(jar.fileName).toBe('sodium.jar.disabled');
    expect(jar.sha1).toBe(createHash('sha1').update(fabricJar).digest('hex'));
    expect(jar.meta?.modId).toBe('sodium');
  });

  it('keeps the sha1 when the jar is corrupt', async () => {
    const jar = await scanJar(new File([corruptJar as Uint8Array<ArrayBuffer>], 'bad.jar'));
    expect(jar.meta).toBeNull();
    expect(jar.sha1).toBe(createHash('sha1').update(corruptJar).digest('hex'));
  });
});

describe('poolSize', () => {
  it('clamps to [2, 8]', () => {
    expect(poolSize(1)).toBe(2);
    expect(poolSize(4)).toBe(4);
    expect(poolSize(32)).toBe(8);
    expect(poolSize(undefined)).toBe(2);
  });
});
