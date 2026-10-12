import murmurhash from 'murmurhash'
import { describe, expect, it } from 'vitest'
import { cfFingerprint } from './murmur2'

const utf8 = (s: string) => new TextEncoder().encode(s)

/** mulberry32: small seeded PRNG so the random-buffer test is deterministic. */
function mulberry32(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('cfFingerprint', () => {
  it('matches reference MurmurHash2 on ASCII without whitespace', () => {
    for (const s of ['', 'a', 'ab', 'abc', 'abcd', 'abcdefghi', 'lattice-fingerprint']) {
      expect(cfFingerprint(utf8(s))).toBe(murmurhash.v2(s, 1))
    }
  })

  it('strips 0x09 0x0A 0x0D 0x20 before hashing', () => {
    expect(cfFingerprint(utf8('a b\tc\r\nd'))).toBe(cfFingerprint(utf8('abcd')))
  })

  it('returns unsigned', () => {
    const rand = mulberry32(0xc0ffee)
    for (let i = 0; i < 100; i++) {
      const buf = new Uint8Array(Math.floor(rand() * 200))
      for (let j = 0; j < buf.length; j++) buf[j] = Math.floor(rand() * 256)
      const h = cfFingerprint(buf)
      expect(h).toBeGreaterThanOrEqual(0)
      expect(h).toBeLessThanOrEqual(0xffffffff)
    }
  })
})
