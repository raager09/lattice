import { describe, expect, it } from 'vitest';
import { readMetadataEntries, parseMetadata } from './metadata';
import { corruptJar, fabricJar, forgeJar, makeJar, neoforgeJar, noMetaJar, quiltJar } from '../../tests/fixtures/jars';

const parse = (jar: Uint8Array) => parseMetadata(readMetadataEntries(jar));

describe('parseMetadata', () => {
  it('parses fabric', () => {
    expect(parse(fabricJar)).toEqual({ modId: 'sodium', displayName: 'Sodium', version: '0.6.0+mc1.21.1', loader: 'fabric', mcRange: '~1.21.1' });
  });
  it('parses quilt', () => {
    expect(parse(quiltJar)).toEqual({ modId: 'qsl', displayName: 'QSL', version: '9.0.0', loader: 'quilt', mcRange: '>=1.21' });
  });
  it('prefers fabric when both fabric and quilt metadata exist', () => {
    const jar = makeJar({
      'fabric.mod.json': '{"id":"x","version":"1"}',
      'quilt.mod.json': '{"quilt_loader":{"id":"x","version":"1"}}',
    });
    expect(parse(jar)?.loader).toBe('fabric');
  });
  it('parses neoforge', () => {
    expect(parse(neoforgeJar)).toEqual({ modId: 'ae2', displayName: 'Applied Energistics 2', version: '19.0.0', loader: 'neoforge', mcRange: '[1.21.1,1.21.2)' });
  });
  it('parses forge with manifest version substitution', () => {
    const m = parse(forgeJar);
    expect(m).toMatchObject({ loader: 'forge', version: '47.1.0', modId: 'examplemod', mcRange: '[1.20.1,1.21)' });
  });
  it('uses unknown for a placeholder version without manifest', () => {
    const jar = makeJar({ 'META-INF/mods.toml': '[[mods]]\nmodId="a"\nversion="${file.jarVersion}"\n' });
    expect(parse(jar)).toMatchObject({ version: 'unknown', displayName: 'a', mcRange: null });
  });
  it('handles fabric array range and missing name', () => {
    const jar = makeJar({ 'fabric.mod.json': '{"id":"a","version":"1","depends":{"minecraft":["1.20","1.21"]}}' });
    expect(parse(jar)).toMatchObject({ displayName: 'a', mcRange: '1.20 || 1.21' });
  });
  it('handles quilt string depends and array versions', () => {
    const jar = makeJar({ 'quilt.mod.json': '{"quilt_loader":{"id":"a","version":"1","depends":["x",{"id":"minecraft","versions":["1.20","1.21"]}]}}' });
    expect(parse(jar)?.mcRange).toBe('1.20 || 1.21');
  });
  it('returns null for jars without metadata', () => {
    expect(parse(noMetaJar)).toBeNull();
  });
  it('returns null on malformed json/toml', () => {
    expect(parse(makeJar({ 'fabric.mod.json': '{nope' }))).toBeNull();
    expect(parse(makeJar({ 'META-INF/mods.toml': '[[mods' }))).toBeNull();
  });
});

describe('readMetadataEntries', () => {
  it('throws on a corrupt zip', () => {
    expect(() => readMetadataEntries(corruptJar)).toThrow();
  });
});
