const M = 0x5bd1e995
const SEED = 1

const isWhitespace = (b: number) => b === 0x09 || b === 0x0a || b === 0x0d || b === 0x20

/**
 * CurseForge fingerprint: 32-bit MurmurHash2 (seed 1) over the bytes with
 * 0x09, 0x0A, 0x0D and 0x20 removed. The seed XOR uses the normalized length.
 */
export function cfFingerprint(buf: Uint8Array): number {
  const data = new Uint8Array(buf.length)
  let len = 0
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]
    if (!isWhitespace(b)) data[len++] = b
  }

  let h = (SEED ^ len) >>> 0
  let i = 0
  for (; i + 4 <= len; i += 4) {
    let k = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24)
    k = Math.imul(k, M)
    k ^= k >>> 24
    k = Math.imul(k, M)
    h = Math.imul(h, M) ^ k
  }

  const tail = len - i
  if (tail > 0) {
    if (tail === 3) h ^= data[i + 2] << 16
    if (tail >= 2) h ^= data[i + 1] << 8
    h ^= data[i]
    h = Math.imul(h, M)
  }

  h ^= h >>> 13
  h = Math.imul(h, M)
  h ^= h >>> 15
  return h >>> 0
}
