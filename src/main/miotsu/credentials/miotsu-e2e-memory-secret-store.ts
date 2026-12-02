import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { SecretStore } from '../../../shared/secure-storage/secret-store'

export const MIOTSU_E2E_MEMORY_STORE_ENV = 'KAIRO_E2E_MIOTSU_STORE'
const SEAL_PREFIX = 'kairo-miotsu-e2e-memory-v1'
const IV_BYTES = 12
const TAG_BYTES = 16

type GuardInput = {
  env: Readonly<Record<string, string | undefined>>
  isPackaged: boolean
}

/** Test-only opt-in; a packaged build never reaches the in-memory key. */
export function miotsuE2EMemoryStoreAllowed(input: GuardInput): boolean {
  return input.env[MIOTSU_E2E_MEMORY_STORE_ENV] === 'memory' && !input.isPackaged
}

export function resolveMiotsuE2ESecretStore(input: GuardInput): SecretStore | null {
  return miotsuE2EMemoryStoreAllowed(input) ? createMiotsuE2EMemorySecretStore() : null
}

/**
 * Ephemeral AES-GCM key for automated UI runs. It reports OS-keychain sealing so the real
 * connect/verify/read path stays exercised; nothing here changes packaged behaviour.
 */
export function createMiotsuE2EMemorySecretStore(): SecretStore {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText) => {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ciphertext = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
      return Buffer.concat([Buffer.from(SEAL_PREFIX, 'utf8'), iv, cipher.getAuthTag(), ciphertext])
    },
    decryptString: (sealed) => {
      const header = Buffer.byteLength(SEAL_PREFIX)
      if (sealed.subarray(0, header).toString('utf8') !== SEAL_PREFIX) {
        throw new Error('not sealed by the Miotsu E2E memory store')
      }
      const iv = sealed.subarray(header, header + IV_BYTES)
      const tag = sealed.subarray(header + IV_BYTES, header + IV_BYTES + TAG_BYTES)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([
        decipher.update(sealed.subarray(header + IV_BYTES + TAG_BYTES)),
        decipher.final()
      ]).toString('utf8')
    },
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    mockKeychain: () => false
  }
}
