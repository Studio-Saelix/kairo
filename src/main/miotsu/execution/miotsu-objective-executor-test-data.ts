import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { listMiotsuObjectiveIssueBindings } from '../../runtime/orchestration/db/miotsu-objectives/miotsu-objective-issue-binding-store'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import type {
  MiotsuObjectiveDocument,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

export const INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
export const API_ORIGIN = 'https://miotsu.example.test'
export const ACCOUNT = 'work'
export const OBJECTIVE_ID = 'obj-binding-example'
export const BRANCH = 'feat/objective-binding'
export const SHA = 'a'.repeat(40)
export const MERGE_SHA = 'b'.repeat(40)

const ISSUES = [101, 102, 103, 104]

export function document(issues = ISSUES): MiotsuObjectiveDocument {
  const deps: Record<number, number[]> = {
    101: [],
    102: [101],
    103: [101],
    104: [102, 103]
  }
  return {
    schemaVersion: 1,
    graphVersion: 'binding-graph-1',
    previewedAt: '2026-12-02T08:00:00Z',
    source: { projectKey: 'MKT', actorId: 'user-7' },
    nodes: issues.map((issueId) => ({
      issueId,
      identifier: `MKT-${issueId}`,
      number: issueId,
      title: `Issue ${issueId}`,
      projectKey: 'MKT',
      stateType: 'started' as const,
      statusName: 'In Progress',
      role: 'target' as const,
      readiness: 'ready' as const,
      dependsOn: deps[issueId] ?? []
    })),
    targets: issues.map((issueId) => ({ issueId, identifier: `MKT-${issueId}`, number: issueId })),
    layers: [[101], [102, 103], [104]],
    ready: [101],
    blocked: [],
    completed: [],
    canceled: [],
    invalid: [],
    context: [],
    warnings: [],
    errors: []
  }
}

export function objective(
  overrides: Partial<MiotsuObjectiveRecord> = {},
  issues = ISSUES
): MiotsuObjectiveRecord {
  return {
    objectiveId: OBJECTIVE_ID,
    revision: 7,
    principalId: 'user-7',
    desiredOutcome: 'Bind the objective graph to the existing orchestration Run.',
    status: 'available',
    executionTarget: { requested: 'interactive' },
    document: document(issues),
    requiredWork: issues.map((issueId) => ({ issueId, issueKind: 'code' as const })),
    acceptanceCriteria: issues.map((issueId) => ({
      issueId,
      criteria: [`Acceptance ${issueId}`]
    })),
    approvedPrerequisites: [],
    repositories: [
      {
        repositoryRef: 'acme/miotsu',
        baseBranch: 'main',
        allowedPaths: ['src/**'],
        issueIds: issues
      }
    ],
    policy: {
      repositoryScope: 'single',
      allowAdditionalRepositories: false,
      maxConcurrentIssues: 2,
      maxFilesChanged: 200
    },
    verification: { criteria: ['Tests pass'], requiredTests: ['unit'], requireCi: false },
    merge: {
      authorized: true,
      method: 'squash',
      requiredChecks: ['ci'],
      requireReview: true
    },
    constraints: {
      maxConcurrentWorkers: 2,
      workerClass: 'agent',
      modelClass: 'standard',
      timeoutSeconds: 3600
    },
    claims: [],
    createdAt: '2026-12-02T08:00:00Z',
    updatedAt: '2026-12-02T08:00:00Z',
    version: 7,
    ...overrides
  }
}

export function result(
  issueId: number,
  overrides: Partial<MiotsuObjectiveRunResult> = {}
): MiotsuObjectiveRunResult {
  return {
    issueId,
    identifier: `MKT-${issueId}`,
    issueKind: 'code',
    repository: 'acme/miotsu',
    branch: BRANCH,
    changedFiles: [`src/issue-${issueId}.ts`],
    prRefs: [
      {
        url: `https://code.example.test/acme/miotsu/pull/${issueId}`,
        number: issueId,
        headSha: SHA
      }
    ],
    implementationSha: SHA,
    criteria: [
      { criterion: 'Tests pass', verified: true },
      { criterion: `Acceptance ${issueId}`, verified: true }
    ],
    tests: [{ name: 'unit', status: 'passed' }],
    checks: [{ name: 'ci', status: 'passed', headSha: SHA, url: 'https://ci.example.test/runs/7' }],
    ciRefs: [],
    review: {
      outcome: 'approved',
      ref: 'https://code.example.test/acme/miotsu/pull/17#review'
    },
    limitations: [],
    completedAt: '2026-12-02T12:00:00Z',
    outcome: 'completed',
    ...overrides
  }
}

export function observed(
  issueId: number,
  overrides: Partial<MiotsuObjectiveObservedEvidence> = {}
): MiotsuObjectiveObservedEvidence {
  return {
    observedAt: '2026-12-02T12:00:00Z',
    issue: { present: true, identifier: `MKT-${issueId}`, state: 'open' },
    repository: { state: 'clean', baseBranch: 'main', headSha: SHA },
    implementation: {
      branch: BRANCH,
      headSha: SHA,
      changedFiles: [`src/issue-${issueId}.ts`],
      prRefs: [
        {
          url: `https://code.example.test/acme/miotsu/pull/${issueId}`,
          number: issueId,
          headSha: SHA
        }
      ]
    },
    checks: [{ name: 'ci', status: 'passed', headSha: SHA, url: 'https://ci.example.test/runs/7' }],
    tests: [{ command: 'unit', status: 'passed', exitCode: 0, headSha: SHA }],
    review: {
      verdict: 'approve',
      ref: 'https://code.example.test/acme/miotsu/pull/17#review',
      findings: []
    },
    criteria: [
      { criterion: 'Tests pass', verified: true },
      { criterion: `Acceptance ${issueId}`, verified: true }
    ],
    limitations: [],
    ...overrides
  }
}

export function ports(
  overrides: Partial<MiotsuObjectiveExecutionPorts> = {},
  db?: OrchestrationDb
): MiotsuObjectiveExecutionPorts {
  return {
    ...(db === undefined
      ? {}
      : {
          dispatch: async (task: { taskId: string; issueId: number }) => {
            const dispatch = createRootDispatch(db, task.taskId, `agent-${task.issueId}`)
            return { ok: true as const, dispatchId: dispatch.id }
          }
        }),
    probe: async ({ binding }) => ({
      issuePresent: true,
      issueIdentifier: `MKT-${binding.issueId}`,
      repositoryState: 'clean',
      headSha: SHA,
      evidence: observed(binding.issueId)
    }),
    merge: async () => ({ ok: true, mergeSha: MERGE_SHA }),
    reportEvidence: async () => ({ ok: true }),
    completeObjective: async () => ({ ok: true }),
    ...overrides
  }
}

export function bindings(context: { db: OrchestrationDb }, runId: string) {
  return listMiotsuObjectiveIssueBindings
    .call(context.db, {
      installationId: INSTALLATION,
      apiOrigin: API_ORIGIN,
      account: ACCOUNT,
      objectiveId: OBJECTIVE_ID,
      revision: 7
    })
    .filter((binding) => binding.runId === runId)
}

export function bindingKey(association: MiotsuObjectiveRunAssociation) {
  return {
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision
  }
}
