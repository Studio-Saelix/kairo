import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'

export function objectiveFixture(
  overrides: Partial<MiotsuObjectiveRecord> = {}
): MiotsuObjectiveRecord {
  return {
    objectiveId: 'obj-01J0EXAMPLE',
    revision: 3,
    principalId: 'user-7',
    desiredOutcome: 'Ship the objective endpoint with tested conformance.',
    status: 'available',
    executionTarget: { requested: 'interactive' },
    document: {
      schemaVersion: 1,
      graphVersion: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3'
    },
    requiredWork: [{ issueId: 42, issueKind: 'code' }],
    acceptanceCriteria: [
      { issueId: 42, criteria: ['The endpoint returns the objective document'] }
    ],
    approvedPrerequisites: [],
    repositories: [
      {
        repositoryRef: 'acme/miotsu',
        baseBranch: 'main',
        allowedPaths: ['src/**'],
        issueIds: [42]
      }
    ],
    policy: {
      repositoryScope: 'single',
      allowAdditionalRepositories: false,
      maxConcurrentIssues: 2,
      maxFilesChanged: 20
    },
    verification: { criteria: ['Tests pass'], requiredTests: ['unit'], requireCi: false },
    merge: { authorized: false, method: 'squash', requiredChecks: [], requireReview: true },
    constraints: {
      maxConcurrentWorkers: 2,
      workerClass: 'agent',
      modelClass: 'standard',
      timeoutSeconds: 3600
    },
    claims: [],
    createdAt: '2026-12-02T08:00:00Z',
    updatedAt: '2026-12-02T08:00:00Z',
    version: 3,
    ...overrides
  }
}
