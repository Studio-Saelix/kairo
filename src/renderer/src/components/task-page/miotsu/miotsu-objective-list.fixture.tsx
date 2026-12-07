import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import type { MiotsuObjectiveRecord } from '../../../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushReceivedObjective } from '../../../../../shared/miotsu/miotsu-push-types'
import { MiotsuIssueList } from './miotsu-issue-list'
import { MiotsuObjectiveList } from './miotsu-objective-list'

const NOW = '2026-12-04T09:20:00.000Z'

const objective: MiotsuObjectiveRecord = {
  objectiveId: 'obj-01J0PUSH',
  revision: 2,
  principalId: 'user-7',
  desiredOutcome: 'Ship the objective event stream with tested conformance.',
  status: 'executing',
  executionTarget: { requested: 'interactive' },
  document: {
    schemaVersion: 1,
    graphVersion: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3f3f3f3f3f3f3f',
    previewedAt: '2026-12-04T08:00:00Z',
    source: { projectKey: 'MKT', actorId: 'user-7' },
    nodes: [],
    targets: [
      { issueId: 42, identifier: 'MKT-42', number: 42 },
      { issueId: 43, identifier: 'MKT-43', number: 43 }
    ],
    layers: [[42, 43]],
    ready: [42, 43],
    blocked: [],
    completed: [],
    canceled: [],
    invalid: [],
    context: [],
    warnings: [],
    errors: []
  },
  requiredWork: [
    { issueId: 42, issueKind: 'code' },
    { issueId: 43, issueKind: 'code' }
  ],
  acceptanceCriteria: [],
  approvedPrerequisites: [],
  repositories: [
    {
      provider: 'github',
      repositoryRef: 'studio/miotsu',
      baseBranch: 'main',
      issueIds: [42, 43]
    }
  ],
  policy: {
    repositoryScope: 'single',
    allowAdditionalRepositories: false,
    maxConcurrentIssues: 2,
    maxFilesChanged: 40
  },
  verification: { criteria: [], requiredTests: [], requireCi: true },
  merge: { authorized: true, method: 'squash', requiredChecks: [], requireReview: true },
  constraints: {
    maxConcurrentWorkers: 2,
    workerClass: 'agent',
    modelClass: 'standard',
    timeoutSeconds: 3600
  },
  claims: [],
  createdAt: '2026-12-04T08:00:00Z',
  updatedAt: NOW,
  version: 7
}

const received: MiotsuPushReceivedObjective[] = [
  {
    objectiveId: 'obj-01J0AVAILABLE',
    revision: 1,
    status: 'available',
    graphVersion: '9a14e45fceea167a5a36dedd4bea2543f3f3f3f3f3f3f3f3f3f3f',
    target: 'worktree',
    repository: 'studio/miotsu',
    baseBranch: 'main',
    issueRefs: [44],
    source: 'stream',
    receivedAt: '2026-12-04T09:18:00.000Z',
    cancelledAt: null
  }
]

const issues: MiotsuIssue[] = [
  {
    id: 'issue-42',
    projectId: 'project-mkt',
    projectRef: 'MKT',
    projectKey: 'MKT',
    identifier: 'MKT-42',
    title: 'Add the objective event stream',
    description: '',
    stateId: 'state-todo',
    assigneeUserId: null,
    priority: 'high',
    parentId: null,
    labelIds: ['label-api'],
    links: [],
    pullRequests: [],
    attachments: [],
    webUrl: null,
    version: 3,
    archived: false,
    createdAt: '2026-12-03T09:00:00Z',
    updatedAt: '2026-12-04T09:00:00Z'
  },
  {
    id: 'issue-43',
    projectId: 'project-mkt',
    projectRef: 'MKT',
    projectKey: 'MKT',
    identifier: 'MKT-43',
    title: 'Resume a stale claim after a restart',
    description: '',
    stateId: 'state-todo',
    assigneeUserId: null,
    priority: 'medium',
    parentId: null,
    labelIds: [],
    links: [],
    pullRequests: [],
    attachments: [],
    webUrl: null,
    version: 2,
    archived: false,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-04T08:30:00Z'
  }
]

const project: MiotsuProjectCatalog = {
  id: 'project-mkt',
  ref: 'MKT',
  key: 'MKT',
  name: 'Miotsu',
  states: [{ id: 'state-todo', name: 'Todo' }],
  labels: [{ id: 'label-api', name: 'api' }],
  issueTypes: [],
  webUrl: null
}

export const withObjectives = defineFixture({
  width: 780,
  render: () => (
    <div className="bg-background">
      <MiotsuObjectiveList
        objectives={[objective]}
        received={received}
        builds={[
          {
            objectiveId: objective.objectiveId,
            revision: objective.revision,
            phase: 'running',
            reason: null,
            branch: 'dev/mkt-42',
            workspaceId: 'repo::/tmp/mkt-42',
            updatedAt: '2026-12-04T09:02:00.000Z'
          }
        ]}
        delivery={{ deliveryId: 'kairo-test-delivery', displayName: 'Studio' }}
        loading={false}
        error={null}
        onRetry={() => undefined}
      />
      <MiotsuIssueList
        error={null}
        loading={false}
        loadingMore={false}
        nextCursor={null}
        truncated={false}
        issues={issues}
        project={project}
        selectedIssue={null}
        onLoadMore={() => undefined}
        onOpen={() => undefined}
        onRetry={() => undefined}
      />
    </div>
  )
})

export const stoppingAndBlocked = defineFixture({
  width: 780,
  render: () => (
    <div className="bg-background">
      <MiotsuObjectiveList
        objectives={[
          objective,
          {
            ...objective,
            objectiveId: 'obj-01J0BLOCKED',
            revision: 1,
            desiredOutcome: 'Add a health check script.',
            status: 'available',
            document: {
              ...objective.document,
              targets: [{ issueId: 45, identifier: 'MKT-45', number: 45 }],
              ready: [45]
            },
            requiredWork: [{ issueId: 45, issueKind: 'code' }],
            repositories: [
              {
                provider: 'github',
                repositoryRef: 'studio/miotsu',
                baseBranch: 'main',
                issueIds: [45]
              }
            ]
          }
        ]}
        received={received}
        builds={[
          {
            objectiveId: objective.objectiveId,
            revision: objective.revision,
            phase: 'stopping',
            reason:
              'stopping: Could not stop every Dispatch for Run run-7: the worker process is still alive',
            branch: 'dev/mkt-42',
            workspaceId: 'repo::/tmp/mkt-42',
            updatedAt: '2026-12-04T09:19:00.000Z'
          },
          {
            objectiveId: 'obj-01J0BLOCKED',
            revision: 1,
            phase: 'blocked',
            reason:
              'No project is enabled for Miotsu builds on this computer. Add one in Settings > Integrations > Miotsu.',
            branch: null,
            workspaceId: null,
            updatedAt: '2026-12-04T09:19:00.000Z'
          }
        ]}
        delivery={{ deliveryId: 'kairo-test-delivery', displayName: 'Studio' }}
        loading={false}
        error={null}
        onRetry={() => undefined}
      />
    </div>
  )
})

export const empty = defineFixture({
  width: 780,
  render: () => (
    <div className="bg-background">
      <MiotsuObjectiveList
        objectives={[]}
        received={[]}
        builds={[]}
        delivery={null}
        loading={false}
        error={null}
        onRetry={() => undefined}
      />
      <MiotsuIssueList
        error={null}
        loading={false}
        loadingMore={false}
        nextCursor={null}
        truncated={false}
        issues={issues}
        project={project}
        selectedIssue={null}
        onLoadMore={() => undefined}
        onOpen={() => undefined}
        onRetry={() => undefined}
      />
    </div>
  )
})
