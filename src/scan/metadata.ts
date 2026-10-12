import { strFromU8, unzipSync } from 'fflate';
import { parse as parseToml } from 'smol-toml';
import type { JarMetadata } from '../sources/types';

export const METADATA_FILES = [
  'fabric.mod.json',
  'quilt.mod.json',
  'META-INF/neoforge.mods.toml',
  'META-INF/mods.toml',
  'META-INF/MANIFEST.MF',
] as const;

export function readMetadataEntries(jar: Uint8Array): Record<string, Uint8Array> {
  const wanted: readonly string[] = METADATA_FILES;
  return unzipSync(jar, { filter: (file) => wanted.includes(file.name) });
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

function joinRange(v: unknown): string | null {
  if (typeof v === 'string') return v || null;
  if (Array.isArray(v)) {
    const parts = v.filter((x): x is string => typeof x === 'string');
    return parts.length ? parts.join(' || ') : null;
  }
  return null;
}

function parseFabric(text: string): JarMetadata | null {
  const j: unknown = JSON.parse(text);
  if (!isObj(j)) return null;
  const modId = str(j.id);
  if (!modId) return null;
  const depends = isObj(j.depends) ? j.depends : {};
  return {
    modId,
    displayName: str(j.name) ?? modId,
    version: str(j.version) ?? 'unknown',
    loader: 'fabric',
    mcRange: joinRange(depends.minecraft),
  };
}

function parseQuilt(text: string): JarMetadata | null {
  const j: unknown = JSON.parse(text);
  if (!isObj(j) || !isObj(j.quilt_loader)) return null;
  const q = j.quilt_loader;
  const modId = str(q.id);
  if (!modId) return null;
  const meta = isObj(q.metadata) ? q.metadata : {};
  let mcRange: string | null = null;
  if (Array.isArray(q.depends)) {
    for (const d of q.depends) {
      if (isObj(d) && d.id === 'minecraft') {
        mcRange = joinRange(d.versions);
        break;
      }
    }
  }
  return {
    modId,
    displayName: str(meta.name) ?? modId,
    version: str(q.version) ?? 'unknown',
    loader: 'quilt',
    mcRange,
  };
}

function manifestVersion(entries: Record<string, Uint8Array>): string | null {
  const raw = entries['META-INF/MANIFEST.MF'];
  if (!raw) return null;
  // Unfold continuation lines (CRLF or LF followed by a single space).
  const text = strFromU8(raw).replace(/\r?\n /g, '');
  for (const line of text.split(/\r?\n/)) {
    const m = /^Implementation-Version:\s*(.*)$/i.exec(line);
    if (m) return m[1].trim() || null;
  }
  return null;
}

function parseForgeToml(text: string, loader: 'forge' | 'neoforge', entries: Record<string, Uint8Array>): JarMetadata | null {
  const t: unknown = parseToml(text);
  if (!isObj(t) || !Array.isArray(t.mods)) return null;
  const mod = t.mods[0];
  if (!isObj(mod)) return null;
  const modId = str(mod.modId);
  if (!modId) return null;
  let version = str(mod.version);
  if (version === null || version.includes('${')) {
    version = manifestVersion(entries) ?? 'unknown';
  }
  let mcRange: string | null = null;
  const deps = isObj(t.dependencies) ? t.dependencies[modId] : undefined;
  if (Array.isArray(deps)) {
    for (const d of deps) {
      if (isObj(d) && d.modId === 'minecraft') {
        mcRange = str(d.versionRange);
        break;
      }
    }
  }
  return { modId, displayName: str(mod.displayName) ?? modId, version, loader, mcRange };
}

export function parseMetadata(entries: Record<string, Uint8Array>): JarMetadata | null {
  const attempts: Array<[string, (text: string) => JarMetadata | null]> = [
    ['fabric.mod.json', parseFabric],
    ['quilt.mod.json', parseQuilt],
    ['META-INF/neoforge.mods.toml', (t) => parseForgeToml(t, 'neoforge', entries)],
    ['META-INF/mods.toml', (t) => parseForgeToml(t, 'forge', entries)],
  ];
  for (const [file, parse] of attempts) {
    const raw = entries[file];
    if (!raw) continue;
    try {
      const meta = parse(strFromU8(raw));
      if (meta) return meta;
    } catch {
      return null;
    }
  }
  return null;
}
