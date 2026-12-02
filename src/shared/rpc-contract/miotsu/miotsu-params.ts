import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  OptionalBoolean,
  OptionalPlainString,
  OptionalString,
  requiredString
} from '../rpc-param-primitives'

const OptionalPositiveInteger = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
    )
    .pipe(z.union([z.number(), z.undefined()]))
    .optional()
)

const selectionFields = {
  installationId: OptionalString,
  apiOrigin: OptionalString,
  account: OptionalString
}

const pageFields = {
  limit: OptionalPositiveInteger,
  cursor: OptionalString,
  maxPages: OptionalPositiveInteger,
  maxItems: OptionalPositiveInteger
}

const idempotencyKeyField = {
  /** The renderer's key for one logical create, reused when it retries after an ambiguous failure. */
  idempotencyKey: OptionalString
}

export const MiotsuConnect = lazyZodSchema(() =>
  z.object({
    baseUrl: requiredString('Miotsu URL is required'),
    token: requiredString('Miotsu token is required'),
    account: OptionalString,
    expiresAt: OptionalString,
    allowLoopbackHttp: OptionalBoolean,
    confirmApiOrigin: OptionalBoolean,
    confirmAuthentication: OptionalBoolean
  })
)

export const MiotsuStatus = lazyZodSchema(() =>
  z
    .object({
      account: OptionalString
    })
    .optional()
)

export const MiotsuSelection = lazyZodSchema(() =>
  z
    .object({
      installationId: OptionalString,
      apiOrigin: OptionalString,
      account: OptionalString
    })
    .optional()
)

export const MiotsuIssueGet = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    ...selectionFields
  })
)

export const MiotsuIssueList = lazyZodSchema(() =>
  z.object({
    project: requiredString('A Miotsu project route reference is required'),
    stateId: OptionalString,
    assigneeUserId: OptionalString,
    labelId: OptionalString,
    parentId: OptionalString,
    priority: OptionalString,
    createdSince: OptionalString,
    updatedSince: OptionalString,
    includeArchived: OptionalBoolean,
    ...pageFields,
    ...selectionFields
  })
)

export const MiotsuIssueSearch = lazyZodSchema(() =>
  z.object({
    project: requiredString('A Miotsu project route reference is required'),
    query: requiredString('A Miotsu search query is required'),
    stateId: OptionalString,
    assigneeUserId: OptionalString,
    includeArchived: OptionalBoolean,
    ...pageFields,
    ...selectionFields
  })
)

export const MiotsuIssueComments = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    createdSince: OptionalString,
    ...pageFields,
    ...selectionFields
  })
)

export const MiotsuIssueContext = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    project: OptionalString,
    ...selectionFields
  })
)

export const MiotsuIssueCreate = lazyZodSchema(() =>
  z.object({
    project: requiredString('A Miotsu project route reference is required'),
    title: requiredString('An issue title is required'),
    description: OptionalPlainString,
    stateId: OptionalString,
    assigneeUserId: OptionalString,
    priority: OptionalString,
    parentId: OptionalString,
    labelIds: z.array(z.string().min(1)).max(200).optional(),
    ...idempotencyKeyField,
    ...selectionFields
  })
)

export const MiotsuIssueComment = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    body: requiredString('A comment body is required'),
    replyToId: OptionalString,
    ...idempotencyKeyField,
    ...selectionFields
  })
)

export const MiotsuIssueTransition = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    toStateId: requiredString('A target state id is required'),
    comment: OptionalPlainString,
    version: OptionalPositiveInteger,
    ifMatch: OptionalPlainString,
    ...selectionFields
  })
)

export const MiotsuIssueLinkPullRequest = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    url: requiredString('A pull-request URL is required'),
    title: OptionalString,
    provider: OptionalString,
    ...selectionFields
  })
)

export const MiotsuIssueUnlinkPullRequest = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    linkId: requiredString('A pull-request link id is required'),
    ...selectionFields
  })
)

export const MiotsuProjectList = lazyZodSchema(() =>
  z.object({
    ...pageFields,
    ...selectionFields
  })
)

export const MiotsuProjectGet = lazyZodSchema(() =>
  z.object({
    project: requiredString('A Miotsu project route reference is required'),
    ...selectionFields
  })
)

const objectiveField = () => ({
  objective: requiredString('A Miotsu objective id is required')
})

const runField = () => ({
  runId: requiredString('The originating Kairo Run id is required')
})

const executionTargetField = () => ({
  executionTarget: z.enum(['interactive', 'ci']).optional()
})

export const MiotsuObjectiveList = lazyZodSchema(() =>
  z
    .object({
      status: z
        .enum(['available', 'claimed', 'executing', 'stale', 'completed', 'failed', 'cancelled'])
        .optional(),
      updatedSince: OptionalString,
      includeClosed: OptionalBoolean,
      limit: OptionalPositiveInteger,
      cursor: OptionalString,
      maxPages: OptionalPositiveInteger,
      maxItems: OptionalPositiveInteger,
      ...selectionFields
    })
    .optional()
)

export const MiotsuObjectiveRead = lazyZodSchema(() =>
  z.object({ ...objectiveField(), ...selectionFields })
)

export const MiotsuObjectiveClaim = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    branch: requiredString('A work branch is required'),
    repository: OptionalString,
    ...executionTargetField(),
    ...selectionFields
  })
)

export const MiotsuObjectiveStart = lazyZodSchema(() =>
  z.object({ ...objectiveField(), runId: OptionalString, ...selectionFields })
)

export const MiotsuObjectiveStatus = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    state: z.enum(['executing', 'blocked', 'waiting', 'failed']),
    message: OptionalPlainString,
    ...selectionFields
  })
)

export const MiotsuObjectiveComplete = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    receiptIds: z.array(z.string().min(16).max(200)).max(100).optional(),
    ...selectionFields
  })
)

export const MiotsuObjectiveEvidence = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    issueId: z.number().int().nonnegative(),
    taskId: OptionalString,
    ...selectionFields
  })
)

export const MiotsuObjectivePause = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    reason: requiredString('A pause reason is required'),
    actionKey: OptionalString,
    ...selectionFields
  })
)

export const MiotsuObjectiveResume = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    actionKey: OptionalString,
    ...selectionFields
  })
)

export const MiotsuObjectiveRetryTask = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    issueId: z.number().int().nonnegative(),
    actionKey: OptionalString,
    ...selectionFields
  })
)

export const MiotsuObjectiveCancelClaim = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    reason: requiredString('A cancellation reason is required'),
    actionKey: OptionalString,
    ...selectionFields
  })
)

export const MiotsuObjectiveRelease = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    reason: requiredString('A release reason is required'),
    ...selectionFields
  })
)

export const MiotsuObjectiveFail = lazyZodSchema(() =>
  z.object({
    ...objectiveField(),
    ...runField(),
    reason: requiredString('A failure reason is required'),
    ...selectionFields
  })
)

export const MiotsuObjectiveSync = lazyZodSchema(() =>
  z.object({ ...objectiveField(), runId: OptionalString, ...selectionFields })
)
