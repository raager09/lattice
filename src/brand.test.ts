import { describe, expect, it } from 'vitest'
import { APP_NAME, APP_ORIGIN } from './brand'

describe('brand', () => {
  it('exposes the app name and origin', () => {
    expect(APP_NAME).toBe('modsync')
    expect(APP_ORIGIN).toBe('https://mc-mod-updater.vercel.app')
  })
})
