import { describe, expect, it } from 'vitest'
import {
  createMiotsuE2EMemorySecretStore,
  MIOTSU_E2E_MEMORY_STORE_ENV,
  miotsuE2EMemoryStoreAllowed,
  resolveMiotsuE2ESecretStore
} from './miotsu-e2e-memory-secret-store'

describe('Miotsu E2E memory secret store', () => {
  it('is refused in a packaged build even with the opt-in environment', () => {
    expect(
      miotsuE2EMemoryStoreAllowed({
        env: { [MIOTSU_E2E_MEMORY_STORE_ENV]: 'memory' },
        isPackaged: true
      })
    ).toBe(false)
    expect(
      resolveMiotsuE2ESecretStore({
        env: { [MIOTSU_E2E_MEMORY_STORE_ENV]: 'memory' },
        isPackaged: true
      })
    ).toBeNull()
  })

  it('is refused without the exact opt-in value', () => {
    expect(miotsuE2EMemoryStoreAllowed({ env: {}, isPackaged: false })).toBe(false)
    expect(
      miotsuE2EMemoryStoreAllowed({
        env: { [MIOTSU_E2E_MEMORY_STORE_ENV]: '1' },
        isPackaged: false
      })
    ).toBe(false)
  })

  it('is enabled only for an unpackaged build with the opt-in value', () => {
    expect(
      resolveMiotsuE2ESecretStore({
        env: { [MIOTSU_E2E_MEMORY_STORE_ENV]: 'memory' },
        isPackaged: false
      })
    ).not.toBeNull()
  })

  it('round-trips sealed values and reports OS-keychain sealing to callers', () => {
    const store = createMiotsuE2EMemorySecretStore()
    const sealed = store.encryptString('sct_example')

    expect(store.isEncryptionAvailable()).toBe(true)
    expect(store.decryptString(sealed)).toBe('sct_example')
    expect(store.describeSealing?.()).toEqual({ kind: 'os-keychain' })
    expect(store.mockKeychain?.()).toBe(false)
    expect(store.describeProtectionGap()).toBeNull()
    expect(sealed.includes('sct_example')).toBe(false)
  })

  it('refuses to decrypt bytes sealed by another instance', () => {
    const first = createMiotsuE2EMemorySecretStore()
    const second = createMiotsuE2EMemorySecretStore()

    expect(() => second.decryptString(first.encryptString('sct_example'))).toThrow()
  })
})
