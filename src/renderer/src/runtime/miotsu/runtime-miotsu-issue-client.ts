import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuComment,
  MiotsuIssue,
  MiotsuIssueCommentsResult,
  MiotsuIssueGetResult,
  MiotsuIssueListResult,
  MiotsuPage,
  MiotsuProjectCatalog,
  MiotsuProjectGetResult,
  MiotsuProjectListResult
} from '../../../../shared/miotsu/miotsu-issue-types'
import type {
  MiotsuCommentWriteResult,
  MiotsuIssueWriteResult,
  MiotsuPullRequestLinkResult,
  MiotsuPullRequestUnlinkResult
} from '../../../../shared/miotsu/miotsu-write-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcMethodName } from '../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../rpc/calls/runtime-rpc-result'

const READ_TIMEOUT_MS = 30_000
const WRITE_TIMEOUT_MS = 60_000

export type MiotsuSelection = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

/** The renderer never speaks HTTP or handles a token; every call is one runtime RPC. */
async function callMiotsuRpc<TResult extends { ok: boolean }>(
  target: RuntimeClientTarget,
  method: RpcMethodName,
  params: unknown,
  timeoutMs: number
): Promise<TResult> {
  try {
    return await callRuntimeRpc<TResult>(target, method, params, { timeoutMs })
  } catch (error) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every Miotsu result union has this failure branch.
    return { ok: false, error: transportError(error) } as unknown as TResult
  }
}

function transportError(error: unknown): MiotsuCredentialError {
  const message =
    error instanceof RuntimeRpcCallError
      ? 'Kairo could not reach the runtime that owns this Miotsu connection.'
      : 'Kairo could not complete the Miotsu request.'
  return { code: 'transport', message, retryable: true }
}

export function miotsuIssueListParams(
  selection: MiotsuSelection,
  args: {
    project: string
    stateId?: string | null
    labelId?: string | null
    assigneeUserId?: string | null
    includeArchived?: boolean
    limit?: number
    cursor?: string | null
  }
): Record<string, unknown> {
  return {
    project: args.project,
    ...(args.stateId ? { stateId: args.stateId } : {}),
    ...(args.labelId ? { labelId: args.labelId } : {}),
    ...(args.assigneeUserId ? { assigneeUserId: args.assigneeUserId } : {}),
    ...(args.includeArchived === true ? { includeArchived: true } : {}),
    ...(args.limit === undefined ? {} : { limit: args.limit }),
    ...(args.cursor ? { cursor: args.cursor } : {}),
    ...selection
  }
}

export async function listMiotsuIssuePage(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  args: Parameters<typeof miotsuIssueListParams>[1]
): Promise<MiotsuIssueListResult> {
  return callMiotsuRpc<MiotsuIssueListResult>(
    target,
    'miotsu.issue.list',
    miotsuIssueListParams(selection, args),
    READ_TIMEOUT_MS
  )
}

export async function searchMiotsuIssuePage(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  args: {
    project: string
    query: string
    stateId?: string | null
    includeArchived?: boolean
    limit?: number
  }
): Promise<MiotsuIssueListResult> {
  return callMiotsuRpc<MiotsuIssueListResult>(
    target,
    'miotsu.issue.search',
    {
      project: args.project,
      query: args.query,
      ...(args.stateId ? { stateId: args.stateId } : {}),
      ...(args.includeArchived === true ? { includeArchived: true } : {}),
      ...(args.limit === undefined ? {} : { limit: args.limit }),
      ...selection
    },
    READ_TIMEOUT_MS
  )
}

export async function getMiotsuIssue(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  issue: string
): Promise<MiotsuIssueGetResult> {
  return callMiotsuRpc<MiotsuIssueGetResult>(
    target,
    'miotsu.issue.get',
    { issue, ...selection },
    READ_TIMEOUT_MS
  )
}

export async function listMiotsuIssueComments(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  issue: string
): Promise<MiotsuIssueCommentsResult> {
  return callMiotsuRpc<MiotsuIssueCommentsResult>(
    target,
    'miotsu.issue.comments',
    { issue, ...selection },
    READ_TIMEOUT_MS
  )
}

export async function listMiotsuProjectPage(
  target: RuntimeClientTarget,
  selection: MiotsuSelection
): Promise<MiotsuProjectListResult> {
  return callMiotsuRpc<MiotsuProjectListResult>(
    target,
    'miotsu.projects.list',
    { ...selection },
    READ_TIMEOUT_MS
  )
}

export async function getMiotsuProject(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  project: string
): Promise<MiotsuProjectGetResult> {
  return callMiotsuRpc<MiotsuProjectGetResult>(
    target,
    'miotsu.projects.get',
    { project, ...selection },
    READ_TIMEOUT_MS
  )
}

export async function createMiotsuIssue(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  args: {
    project: string
    title: string
    description?: string
    stateId?: string
    assigneeUserId?: string
    priority?: string
    labelIds?: readonly string[]
    /** Kept by the draft across a retry so a dropped response cannot create twice. */
    idempotencyKey: string
  }
): Promise<MiotsuIssueWriteResult> {
  return callMiotsuRpc<MiotsuIssueWriteResult>(
    target,
    'miotsu.issue.create',
    {
      project: args.project,
      title: args.title,
      ...(args.description === undefined ? {} : { description: args.description }),
      ...(args.stateId === undefined ? {} : { stateId: args.stateId }),
      ...(args.assigneeUserId === undefined ? {} : { assigneeUserId: args.assigneeUserId }),
      ...(args.priority === undefined ? {} : { priority: args.priority }),
      ...(args.labelIds === undefined ? {} : { labelIds: [...args.labelIds] }),
      idempotencyKey: args.idempotencyKey,
      ...selection
    },
    WRITE_TIMEOUT_MS
  )
}

export async function createMiotsuComment(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  args: { issue: string; body: string; idempotencyKey: string }
): Promise<MiotsuCommentWriteResult> {
  return callMiotsuRpc<MiotsuCommentWriteResult>(
    target,
    'miotsu.issue.comment',
    { issue: args.issue, body: args.body, idempotencyKey: args.idempotencyKey, ...selection },
    WRITE_TIMEOUT_MS
  )
}

export async function transitionMiotsuIssue(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  args: { issue: string; toStateId: string; version?: number; comment?: string }
): Promise<MiotsuIssueWriteResult> {
  return callMiotsuRpc<MiotsuIssueWriteResult>(
    target,
    'miotsu.issue.transition',
    {
      issue: args.issue,
      toStateId: args.toStateId,
      ...(args.version === undefined ? {} : { version: args.version }),
      ...(args.comment === undefined ? {} : { comment: args.comment }),
      ...selection
    },
    WRITE_TIMEOUT_MS
  )
}

export async function linkMiotsuPullRequest(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  args: { issue: string; url: string }
): Promise<MiotsuPullRequestLinkResult> {
  return callMiotsuRpc<MiotsuPullRequestLinkResult>(
    target,
    'miotsu.issue.linkPr',
    { issue: args.issue, url: args.url, ...selection },
    WRITE_TIMEOUT_MS
  )
}

export async function unlinkMiotsuPullRequest(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  args: { issue: string; linkId: string }
): Promise<MiotsuPullRequestUnlinkResult> {
  return callMiotsuRpc<MiotsuPullRequestUnlinkResult>(
    target,
    'miotsu.issue.unlinkPr',
    { issue: args.issue, linkId: args.linkId, ...selection },
    WRITE_TIMEOUT_MS
  )
}

/** A fresh key for one logical create; the draft reuses it when the user retries. */
export function newMiotsuIdempotencyKey(): string {
  return createNonSecureContextUuid()
}

export type MiotsuIssuePage = MiotsuPage<MiotsuIssue>
export type MiotsuCommentList = readonly MiotsuComment[]
export type MiotsuProjectList = readonly MiotsuProjectCatalog[]
