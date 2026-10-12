import { strToU8, zipSync } from 'fflate';

export function makeJar(files: Record<string, string | Uint8Array>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(files)) {
    entries[name] = typeof data === 'string' ? strToU8(data) : data;
  }
  return zipSync(entries);
}

function seededBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

export const fabricJar = makeJar({
  'fabric.mod.json': JSON.stringify({
    id: 'sodium',
    name: 'Sodium',
    version: '0.6.0+mc1.21.1',
    depends: { minecraft: '~1.21.1' },
  }),
});

export const quiltJar = makeJar({
  'quilt.mod.json': JSON.stringify({
    quilt_loader: {
      id: 'qsl',
      version: '9.0.0',
      metadata: { name: 'QSL' },
      depends: [{ id: 'minecraft', versions: '>=1.21' }],
    },
  }),
});

export const neoforgeJar = makeJar({
  'META-INF/neoforge.mods.toml': `modLoader = "javafml"
[[mods]]
modId = "ae2"
displayName = "Applied Energistics 2"
version = "19.0.0"

[[dependencies.ae2]]
modId = "minecraft"
type = "required"
versionRange = "[1.21.1,1.21.2)"
`,
});

export const forgeJar = makeJar({
  'META-INF/mods.toml': `modLoader = "javafml"
[[mods]]
modId = "examplemod"
displayName = "Example Mod"
version = "\${file.jarVersion}"

[[dependencies.examplemod]]
modId = "minecraft"
mandatory = true
versionRange = "[1.20.1,1.21)"
`,
  'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\nImplementation-Version: 47.1.0\r\n',
});

export const corruptJar: Uint8Array = seededBytes(512, 1234);

export const noMetaJar = makeJar({ 'a.class': new Uint8Array([0xca, 0xfe, 0xba, 0xbe]) });
