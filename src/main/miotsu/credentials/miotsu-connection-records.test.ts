import { describe, expect, it } from 'vitest'
import { issueTestConnection } from '../issues/miotsu-issue-test-fixture'
import { parseStoredMiotsuConnection, toMiotsuConnectionStatus } from './miotsu-connection-records'

describe('stored Miotsu connection records', () => {
  it('derives the status web origin from the parsed manifest', () => {
    const record = issueTestConnection()
    const parsed = parseStoredMiotsuConnection({ ...record })
    expect(parsed).not.toBeNull()
    if (parsed === null) {
      return
    }
    const manifestWebOrigin = new URL(parsed.manifest.web.baseUrl).origin
    expect(toMiotsuConnectionStatus(parsed, true).webOrigin).toBe(manifestWebOrigin)
  })

  it('rejects a tampered record whose stored web origin differs from the manifest', () => {
    const record = issueTestConnection()
    expect(
      parseStoredMiotsuConnection({ ...record, webOrigin: 'https://attacker.example.test' })
    ).toBeNull()
  })
})
