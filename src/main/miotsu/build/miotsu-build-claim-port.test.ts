import { expect, it, vi } from 'vitest'
import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import { claimThroughService } from './miotsu-build-claim-port'

const association = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  objectiveId: 'obj-01J0EXAMPLE',
  revision: 4,
  graphVersion: 'graph-4',
  principalId: 'user-7',
  runId: 'run-4',
  claimId: 'claim-4',
  executionRef: 'exec-4',
  claimKey: 'key-4',
  branch: 'dev/mkt-42',
  repository: 'acme/miotsu',
  baseBranch: 'main',
  executionTarget: 'interactive',
  objectiveVersion: 104,
  objectiveStatus: 'claimed',
  claimState: 'claimed',
  claimVersion: 1,
  consumerId: 'consumer-1',
  credentialFingerprint: 'fingerprint',
  executionOwnerId: 'owner-1',
  started: false,
  connectionState: 'connected',
  lastReportedState: null,
  lastStatusKey: null,
  lastStatusHash: null,
  lastStatusState: null,
  lastStatusMessage: null,
  lastCompletionKey: null,
  lastCompletionReceipts: null,
  lastSuccessfulSyncAt: null,
  lastError: null,
  createdAt: '2026-12-06T09:00:00.000Z',
  updatedAt: '2026-12-06T09:00:00.000Z'
} satisfies MiotsuObjectiveRunAssociation

it('forwards the admitted revision and graph version through the production claim adapter', async () => {
  const claim = vi.fn(async () => ({
    ok: true as const,
    association,
    claimId: 'claim-4'
  }))
  await claimThroughService(
    { claim },
    {
      selection: {
        installationId: association.installationId,
        apiOrigin: association.apiOrigin,
        account: association.account
      },
      objectiveId: association.objectiveId,
      branch: association.branch,
      repositoryRef: association.repository,
      expectedRevision: 3,
      expectedGraphVersion: 'graph-3'
    }
  )
  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({
      objective: association.objectiveId,
      expectedRevision: 3,
      expectedGraphVersion: 'graph-3'
    })
  )
})
