import { describe, expect, it } from 'vitest'
import { issueTestConnection } from '../issues/miotsu-issue-test-fixture'
import { parseStoredMiotsuConnection, toMiotsuConnectionStatus } from './miotsu-connection-records'

describe('stored Miotsu connection records', () => {
  it('derives the status web origin from the parsed manifest', () => {
    const record = issueTestConnection({ projectIds: ['project-1'] })
    const parsed = parseStoredMiotsuConnection({ ...record })
    expect(parsed).not.toBeNull()
    if (parsed === null) {
      return
    }
    const manifestWebOrigin = new URL(parsed.manifest.web.baseUrl).origin
    const status = toMiotsuConnectionStatus(parsed, true)
    expect(status.webOrigin).toBe(manifestWebOrigin)
    expect(status.projectIds).toEqual(['project-1'])
  })

  it('reads a record saved before introspection as project-unrestricted', () => {
    const legacy: Record<string, unknown> = { ...issueTestConnection() }
    delete legacy.projectIds
    const parsed = parseStoredMiotsuConnection(legacy)
    expect(parsed?.projectIds).toEqual([])
  })

  it('rejects a tampered record whose stored web origin differs from the manifest', () => {
    const record = issueTestConnection()
    expect(
      parseStoredMiotsuConnection({ ...record, webOrigin: 'https://attacker.example.test' })
    ).toBeNull()
  })
})
