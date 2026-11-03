import { isDisabledJarName } from '../files/names';
import type { JarMetadata, ScannedJar } from '../sources/types';
import { cfFingerprint } from './murmur2';
import { parseMetadata, readMetadataEntries } from './metadata';

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function scanJar(file: File): Promise<ScannedJar> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha1 = hex(await crypto.subtle.digest('SHA-1', bytes));
  let meta: JarMetadata | null = null;
  try {
    meta = parseMetadata(readMetadataEntries(bytes));
  } catch {
    meta = null;
  }
  return { id: file.name, fileName: file.name, size: bytes.byteLength, sha1, cfFingerprint: cfFingerprint(bytes), meta,
    disabled: isDisabledJarName(file.name) };
}
