import { afterEach, describe, expect, it } from 'vitest'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import { MiotsuClaimIntentCredentialError } from '../../runtime/orchestration/db/miotsu-objectives/miotsu-objective-lease-store'

const INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const API_ORIGIN = 'https://miotsu.example.test'
const ACCOUNT = 'work'
const OBJECTIVE = 'obj-01J0EXAMPLE'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

describe('Miotsu objective claim intent credentials', () => {
  it('binds a pending claim intent to its credential and never abandons another credential', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const key = {
      installationId: INSTALLATION,
      apiOrigin: API_ORIGIN,
      account: ACCOUNT,
      objectiveId: OBJECTIVE,
      revision: 3,
      graphVersion: 'graph-b11'
    }
    const base = {
      ...key,
      branch: 'feat/objective-endpoint',
      repository: 'acme/miotsu',
      baseBranch: 'main',
      executionTarget: 'interactive' as const
    }
    const first = context.db.beginMiotsuObjectiveClaimIntent({
      ...base,
      executionRef: 'ref-credential-a',
      claimKey: 'key-credential-a',
      credentialFingerprint: 'fingerprint-a'
    })
    expect(() =>
      context.db.beginMiotsuObjectiveClaimIntent({
        ...base,
        executionRef: 'ref-credential-b',
        claimKey: 'key-credential-b',
        credentialFingerprint: 'fingerprint-b'
      })
    ).toThrow(MiotsuClaimIntentCredentialError)
    context.db.abandonMiotsuObjectiveClaimIntent(first, 'fingerprint-b')
    expect(context.db.getMiotsuObjectiveClaimIntent(key)?.state).toBe('pending')
    context.db.abandonMiotsuObjectiveClaimIntent(first, 'fingerprint-a')
    expect(context.db.getMiotsuObjectiveClaimIntent(key)?.state).toBe('abandoned')
  })
})
