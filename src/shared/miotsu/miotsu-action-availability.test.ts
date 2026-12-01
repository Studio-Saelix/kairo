import { describe, expect, it } from 'vitest'
import { resolveMiotsuActionAvailability } from './miotsu-action-availability'

const CAPABILITIES = [
  { name: 'projects.read', version: 1 },
  { name: 'issues.read', version: 1 },
  { name: 'issues.list', version: 1 },
  { name: 'comments.read', version: 1 },
  { name: 'issues.create', version: 1 },
  { name: 'issues.transition', version: 1 },
  { name: 'comments.create', version: 1 },
  { name: 'pullRequests.link', version: 1 }
]

const VERIFIED = {
  scopes: ['project:read'],
  capabilities: CAPABILITIES,
  lastVerifiedAt: '2026-12-01T00:00:00.000Z',
  credentialPresent: true
}

describe('Miotsu task-page action availability', () => {
  it('hides a write the introspected token scopes do not grant', () => {
    expect(resolveMiotsuActionAvailability(VERIFIED, 'comment')).toMatchObject({
      available: false,
      reason: 'scope-not-granted',
      requiredScope: 'comment:create'
    })
  })

  it('never treats an empty scope list as permission to write', () => {
    expect(
      resolveMiotsuActionAvailability({ ...VERIFIED, scopes: [] }, 'createIssue')
    ).toMatchObject({
      available: false,
      reason: 'scope-not-granted',
      requiredScope: 'issue:create'
    })
  })

  it('keeps a read action available when the token has no write scopes', () => {
    expect(resolveMiotsuActionAvailability({ ...VERIFIED, scopes: [] }, 'readIssues')).toEqual({
      available: true,
      capability: 'issues.list'
    })
  })

  it('shows a write only when both the token scope and the advertised capability are present', () => {
    expect(
      resolveMiotsuActionAvailability(
        { ...VERIFIED, scopes: ['project:read', 'comment:create'] },
        'comment'
      )
    ).toEqual({ available: true, capability: 'comments.create' })
  })

  it('hides an action the manifest does not advertise', () => {
    const status = {
      ...VERIFIED,
      capabilities: CAPABILITIES.filter((entry) => entry.name !== 'issues.create')
    }
    expect(resolveMiotsuActionAvailability(status, 'createIssue')).toMatchObject({
      available: false,
      reason: 'capability-not-advertised',
      capability: 'issues.create'
    })
  })

  it('hides a write the recorded token scopes do not grant', () => {
    const status = {
      ...VERIFIED,
      scopes: ['project:read', 'issue:create', 'issue:transition']
    }
    expect(resolveMiotsuActionAvailability(status, 'comment')).toMatchObject({
      available: false,
      reason: 'scope-not-granted',
      requiredScope: 'comment:create'
    })
    expect(resolveMiotsuActionAvailability(status, 'createIssue')).toEqual({
      available: true,
      capability: 'issues.create'
    })
  })

  it('hides every action until the connection is verified', () => {
    expect(
      resolveMiotsuActionAvailability({ ...VERIFIED, lastVerifiedAt: null }, 'transition')
    ).toMatchObject({ available: false, reason: 'not-verified' })
  })

  it('hides every action when the sealed token is gone', () => {
    expect(
      resolveMiotsuActionAvailability({ ...VERIFIED, credentialPresent: false }, 'createIssue')
    ).toMatchObject({ available: false, reason: 'credential-missing' })
  })

  it('refuses a capability version this consumer does not implement', () => {
    const status = {
      ...VERIFIED,
      capabilities: CAPABILITIES.map((entry) =>
        entry.name === 'comments.create' ? { name: entry.name, version: 2 } : entry
      )
    }
    expect(resolveMiotsuActionAvailability(status, 'comment')).toMatchObject({
      available: false,
      reason: 'capability-not-advertised'
    })
  })
})
