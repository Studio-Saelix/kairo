import { afterEach, describe, expect, it, vi } from 'vitest'

const KAIRO_ORIGIN = 'https://skills.kairo.example.test'

afterEach(() => {
  globalThis.__KAIRO_CLOUD_BUILD__ = undefined
  vi.resetModules()
})

describe('skill share links', () => {
  it('accepts a share link on the configured Kairo origin', async () => {
    globalThis.__KAIRO_CLOUD_BUILD__ = { configured: true, apiUrl: KAIRO_ORIGIN }
    vi.resetModules()
    const { parseSkillShareId } = await import('./skill-share-link')

    expect(parseSkillShareId(`${KAIRO_ORIGIN}/skills/share/AbC_123-xyz`)).toBe('AbC_123-xyz')
  })

  it('keeps parsing a legacy orca: share link', async () => {
    const { parseSkillShareId } = await import('./skill-share-link')

    expect(parseSkillShareId('orca://skills/share/legacy_share')).toBe('legacy_share')
  })

  it('rejects a share link on another https host', async () => {
    globalThis.__KAIRO_CLOUD_BUILD__ = { configured: true, apiUrl: KAIRO_ORIGIN }
    vi.resetModules()
    const { parseSkillShareId } = await import('./skill-share-link')

    expect(parseSkillShareId('https://attacker.test/skills/share/abc')).toBeNull()
  })
})
