import { describe, expect, it } from 'vitest'
import indexHtml from '../index.html?raw'
import robots from '../public/robots.txt?raw'
import sitemap from '../public/sitemap.xml?raw'
import { APP_NAME, APP_ORIGIN } from './brand'

describe('brand', () => {
  it('exposes the app name and origin', () => {
    expect(APP_NAME).toBe('lattice')
    expect(APP_ORIGIN).toBe('https://lattice.wtf')
  })

  it('keeps the static SEO files on the app origin', () => {
    const urls = [indexHtml, robots, sitemap].join('\n').match(/https?:\/\/[^\s"'<]+/g) ?? []
    const own = urls.filter((u) => !u.startsWith('https://schema.org') && !u.startsWith('http://www.sitemaps.org'))
    expect(own.length).toBeGreaterThan(0)
    for (const u of own) expect(u.startsWith(`${APP_ORIGIN}/`)).toBe(true)
    expect(indexHtml).toContain(`<link rel="canonical" href="${APP_ORIGIN}/" />`)
  })
})
