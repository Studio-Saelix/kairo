import { describe, expect, it } from 'vitest'
import type { MiotsuObjectiveRecord } from '../../../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushReceivedObjective } from '../../../../../shared/miotsu/miotsu-push-types'
import { mergeMiotsuObjectiveRows } from './miotsu-objective-rows'

const DELIVERY = { deliveryId: 'kairo-studio', displayName: 'Studio' }

describe('Miotsu objective rows', () => {
  it('applies a pushed cancel to the listed row without hiding it', () => {
    const rows = mergeMiotsuObjectiveRows(
      [objective({ objectiveId: 'obj-1', revision: 1, status: 'available' })],
      [
        received({
          objectiveId: 'obj-1',
          revision: 2,
          status: 'cancelled',
          deliveryId: 'kairo-studio'
        })
      ],
      [],
      DELIVERY
    )

    expect(rows.listed).toHaveLength(1)
    expect(rows.listed[0].objective.status).toBe('cancelled')
    expect(rows.listed[0].pushed?.source).toBe('stream')
    expect(rows.listed[0].addressee).toBe('Studio')
    expect(rows.delivered).toHaveLength(0)
  })

  it('ignores an older pushed revision and never downgrades a terminal row', () => {
    const rows = mergeMiotsuObjectiveRows(
      [
        objective({ objectiveId: 'obj-1', revision: 3, status: 'executing' }),
        objective({ objectiveId: 'obj-2', revision: 2, status: 'completed' })
      ],
      [
        received({ objectiveId: 'obj-1', revision: 2, status: 'claimed' }),
        received({ objectiveId: 'obj-2', revision: 3, status: 'available' })
      ],
      [],
      DELIVERY
    )

    expect(rows.listed[0].objective.status).toBe('executing')
    expect(rows.listed[1].objective.status).toBe('completed')
  })

  it('carries the build phase only for the current revision', () => {
    const rows = mergeMiotsuObjectiveRows(
      [objective({ objectiveId: 'obj-1', revision: 3, status: 'executing' })],
      [],
      [
        build({ objectiveId: 'obj-1', revision: 3, phase: 'running' }),
        build({ objectiveId: 'obj-1', revision: 2, phase: 'blocked' })
      ],
      DELIVERY
    )

    expect(rows.listed[0].build?.phase).toBe('running')
  })

  it('shows a delivered-only objective and prefers the server display name', () => {
    const rows = mergeMiotsuObjectiveRows(
      [],
      [
        received({
          objectiveId: 'obj-2',
          status: 'available',
          deliveryId: 'kairo-other',
          deliveryName: 'Workstation'
        })
      ],
      [],
      DELIVERY
    )

    expect(rows.listed).toHaveLength(0)
    expect(rows.delivered).toHaveLength(1)
    expect(rows.delivered[0].addressee).toBe('Workstation')
  })
})

function objective(
  overrides: Pick<MiotsuObjectiveRecord, 'objectiveId' | 'revision' | 'status'>
): MiotsuObjectiveRecord {
  return {
    objectiveId: overrides.objectiveId,
    revision: overrides.revision,
    principalId: 'user-7',
    desiredOutcome: 'Ship the objective event stream.',
    status: overrides.status,
    executionTarget: { requested: 'interactive' },
    deliveryId: 'kairo-studio',
    document: {
      schemaVersion: 1,
      graphVersion: 'g-1',
      previewedAt: '2026-12-04T08:00:00Z',
      source: { projectKey: 'MKT', actorId: 'user-7' },
      nodes: [],
      targets: [],
      layers: [],
      ready: [],
      blocked: [],
      completed: [],
      canceled: [],
      invalid: [],
      context: [],
      warnings: [],
      errors: []
    },
    requiredWork: [],
    acceptanceCriteria: [],
    approvedPrerequisites: [],
    repositories: [],
    policy: {
      repositoryScope: 'single',
      allowAdditionalRepositories: false,
      maxConcurrentIssues: 1,
      maxFilesChanged: 10
    },
    verification: { criteria: [], requiredTests: [], requireCi: false },
    merge: { authorized: true, method: 'squash', requiredChecks: [], requireReview: true },
    constraints: {
      maxConcurrentWorkers: 1,
      workerClass: 'agent',
      modelClass: 'standard',
      timeoutSeconds: 3600
    },
    claims: [],
    createdAt: '2026-12-04T08:00:00Z',
    updatedAt: '2026-12-04T09:00:00Z',
    version: 1
  }
}

function build(overrides: {
  objectiveId: string
  revision: number
  phase: 'waiting' | 'starting' | 'running' | 'blocked'
}) {
  return {
    objectiveId: overrides.objectiveId,
    revision: overrides.revision,
    phase: overrides.phase,
    reason: null,
    branch: 'dev/mkt-42',
    workspaceId: 'repo::/tmp/mkt-42',
    updatedAt: '2026-12-04T09:02:00.000Z'
  }
}

function received(
  overrides: Partial<MiotsuPushReceivedObjective> &
    Pick<MiotsuPushReceivedObjective, 'objectiveId' | 'status'>
): MiotsuPushReceivedObjective {
  const base: MiotsuPushReceivedObjective = {
    objectiveId: overrides.objectiveId,
    revision: 1,
    status: overrides.status,
    graphVersion: 'g-1',
    target: null,
    repository: 'acme/miotsu',
    baseBranch: 'main',
    issueRefs: [42],
    source: 'stream',
    receivedAt: '2026-12-04T09:01:00.000Z',
    cancelledAt: null
  }
  return { ...base, ...overrides }
}
