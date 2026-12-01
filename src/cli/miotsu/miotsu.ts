import type {
  MiotsuConnectResult,
  MiotsuCredentialError,
  MiotsuDisconnectResult,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuIssueCommentsResult,
  MiotsuIssueContextResult,
  MiotsuIssueGetResult,
  MiotsuIssueListResult
} from '../../shared/miotsu/miotsu-issue-types'
import type {
  MiotsuCommentWriteResult,
  MiotsuIssueWriteResult,
  MiotsuPullRequestLinkResult,
  MiotsuPullRequestUnlinkResult
} from '../../shared/miotsu/miotsu-write-types'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { resolveCurrentMiotsuIssue } from './miotsu-current-issue'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import {
  formatMiotsuDisconnect,
  formatMiotsuStatus,
  formatMiotsuStatusList,
  formatMiotsuVerification
} from './miotsu-format'
import {
  formatMiotsuCommentsResult,
  formatMiotsuContext,
  formatMiotsuIssueListResult,
  formatMiotsuIssueResult
} from './miotsu-issue-format'
import {
  formatMiotsuCommentWriteResult,
  formatMiotsuIssueWriteResult,
  formatMiotsuPullRequestLinkResult,
  formatMiotsuPullRequestUnlinkResult
} from './miotsu-write-format'

const TOKEN_ENV = 'KAIRO_MIOTSU_TOKEN'
const MAX_TOKEN_LENGTH = 4096

type Flags = Map<string, string | boolean>

export const MIOTSU_HANDLERS: Record<string, CommandHandler> = {
  'miotsu connect': async ({ client, flags, json }) => {
    const baseUrl = getRequiredStringFlag(flags, 'url')
    const token = await readMiotsuToken()
    const response = await client.call<MiotsuConnectResult>('miotsu.connect', {
      baseUrl,
      token,
      ...stringArg(flags, 'account'),
      ...stringArg(flags, 'expires-at', 'expiresAt'),
      ...(flags.get('allow-loopback-http') === true ? { allowLoopbackHttp: true } : {}),
      ...(flags.get('confirm-api-origin') === true ? { confirmApiOrigin: true } : {}),
      ...(flags.get('confirm-authentication') === true ? { confirmAuthentication: true } : {})
    })
    throwOnFailure(response.result)
    printResult(response, json, (result) => (result.ok ? formatMiotsuStatus(result.status) : ''))
  },
  'miotsu status': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuStatusResult>('miotsu.status', {
      ...stringArg(flags, 'account')
    })
    throwOnFailure(response.result)
    printResult(response, json, (result) =>
      result.ok ? formatMiotsuStatusList(result.connections, result.credentialProtection) : ''
    )
  },
  'miotsu disconnect': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuDisconnectResult>(
      'miotsu.disconnect',
      selection(flags)
    )
    throwOnFailure(response.result)
    printResult(response, json, (result) =>
      result.ok ? formatMiotsuDisconnect(result.connection, result.revoked) : ''
    )
  },
  'miotsu verify': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuVerifyResult>('miotsu.verify', selection(flags))
    throwOnFailure(response.result)
    printResult(response, json, (result) =>
      result.ok ? formatMiotsuVerification(result.verification) : ''
    )
  },
  'miotsu issue get': async ({ client, flags, json, cwd }) => {
    const target = await issueTarget(client, flags, cwd)
    const response = await client.call<MiotsuIssueGetResult>('miotsu.issue.get', {
      issue: target.issue,
      ...selection(flags),
      ...target.selection
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuIssueResult)
  },
  'miotsu issue list': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuIssueListResult>('miotsu.issue.list', {
      project: getRequiredStringFlag(flags, 'project'),
      ...stringArg(flags, 'state-id', 'stateId'),
      ...stringArg(flags, 'assignee-user-id', 'assigneeUserId'),
      ...stringArg(flags, 'label-id', 'labelId'),
      ...stringArg(flags, 'parent-id', 'parentId'),
      ...stringArg(flags, 'priority'),
      ...stringArg(flags, 'created-since', 'createdSince'),
      ...stringArg(flags, 'updated-since', 'updatedSince'),
      ...(flags.get('include-archived') === true ? { includeArchived: true } : {}),
      ...numberArg(flags, 'limit'),
      ...stringArg(flags, 'cursor'),
      ...numberArg(flags, 'max-pages', 'maxPages'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuIssueListResult)
  },
  'miotsu issue search': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuIssueListResult>('miotsu.issue.search', {
      project: getRequiredStringFlag(flags, 'project'),
      query: getRequiredStringFlag(flags, 'query'),
      ...stringArg(flags, 'state-id', 'stateId'),
      ...stringArg(flags, 'assignee-user-id', 'assigneeUserId'),
      ...(flags.get('include-archived') === true ? { includeArchived: true } : {}),
      ...numberArg(flags, 'limit'),
      ...stringArg(flags, 'cursor'),
      ...numberArg(flags, 'max-pages', 'maxPages'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuIssueListResult)
  },
  'miotsu issue comments': async ({ client, flags, json, cwd }) => {
    const target = await issueTarget(client, flags, cwd)
    const response = await client.call<MiotsuIssueCommentsResult>('miotsu.issue.comments', {
      issue: target.issue,
      ...selection(flags),
      ...target.selection,
      ...stringArg(flags, 'since', 'createdSince'),
      ...numberArg(flags, 'limit'),
      ...stringArg(flags, 'cursor'),
      ...numberArg(flags, 'max-pages', 'maxPages'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuCommentsResult)
  },
  'miotsu issue context': async ({ client, flags, json, cwd }) => {
    const target = await issueTarget(client, flags, cwd)
    const response = await client.call<MiotsuIssueContextResult>('miotsu.issue.context', {
      issue: target.issue,
      ...selection(flags),
      ...target.selection,
      ...stringArg(flags, 'project')
    })
    throwOnFailure(response.result)
    printResult(response, json, (result) => (result.ok ? formatMiotsuContext(result) : ''))
  },
  'miotsu issue create': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuIssueWriteResult>('miotsu.issue.create', {
      project: getRequiredStringFlag(flags, 'project'),
      title: getRequiredStringFlag(flags, 'title'),
      ...stringArg(flags, 'description'),
      ...stringArg(flags, 'state-id', 'stateId'),
      ...stringArg(flags, 'assignee-user-id', 'assigneeUserId'),
      ...stringArg(flags, 'priority'),
      ...stringArg(flags, 'parent-id', 'parentId'),
      ...listArg(flags, 'label-ids', 'labelIds'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuIssueWriteResult)
  },
  'miotsu issue comment': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuCommentWriteResult>('miotsu.issue.comment', {
      issue: getRequiredStringFlag(flags, 'issue'),
      body: getRequiredStringFlag(flags, 'body'),
      ...stringArg(flags, 'reply-to-id', 'replyToId'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuCommentWriteResult)
  },
  'miotsu issue transition': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuIssueWriteResult>('miotsu.issue.transition', {
      issue: getRequiredStringFlag(flags, 'issue'),
      toStateId: getRequiredStringFlag(flags, 'to-state-id'),
      ...stringArg(flags, 'comment'),
      ...numberArg(flags, 'version'),
      ...stringArg(flags, 'if-match', 'ifMatch'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuIssueWriteResult)
  },
  'miotsu issue link-pr': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuPullRequestLinkResult>('miotsu.issue.linkPr', {
      issue: getRequiredStringFlag(flags, 'issue'),
      url: getRequiredStringFlag(flags, 'url'),
      ...stringArg(flags, 'title'),
      ...stringArg(flags, 'provider'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuPullRequestLinkResult)
  },
  'miotsu issue unlink-pr': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuPullRequestUnlinkResult>('miotsu.issue.unlinkPr', {
      issue: getRequiredStringFlag(flags, 'issue'),
      linkId: getRequiredStringFlag(flags, 'link-id'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuPullRequestUnlinkResult)
  }
}

async function issueTarget(
  client: RuntimeClient,
  flags: Flags,
  cwd: string
): Promise<{
  issue: string
  selection: { installationId?: string; apiOrigin?: string }
}> {
  if (flags.get('current') === true) {
    if (getOptionalStringFlag(flags, 'issue') !== undefined) {
      throw new RuntimeClientError('invalid_argument', 'Pass either <id> or --current, not both')
    }
    const resolved = await resolveCurrentMiotsuIssue(client, cwd)
    if (resolved.notice) {
      process.stderr.write(`${resolved.notice}\n`)
    }
    return {
      issue: resolved.issueId,
      selection: { installationId: resolved.installationId, apiOrigin: resolved.apiOrigin }
    }
  }
  return { issue: getRequiredStringFlag(flags, 'issue'), selection: {} }
}

function stringArg(flags: Flags, name: string, key = name): Record<string, string> {
  const value = getOptionalStringFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

function numberArg(flags: Flags, name: string, key = name): Record<string, number> {
  const value = getOptionalPositiveIntegerFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

function listArg(flags: Flags, name: string, key = name): Record<string, string[]> {
  const value = getOptionalStringFlag(flags, name)
  if (value === undefined) {
    return {}
  }
  const items = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return items.length === 0 ? {} : { [key]: items }
}

function throwOnFailure(result: { ok: true } | { ok: false; error: MiotsuCredentialError }): void {
  if (!result.ok) {
    const { status, detail, retryable, currentVersion, retryAfterSeconds } = result.error
    const message =
      retryAfterSeconds === undefined
        ? result.error.message
        : `${result.error.message} Retry after ${retryAfterSeconds} seconds.`
    throw new RuntimeClientError(result.error.code, message, {
      ...(status === undefined ? {} : { status }),
      ...(detail === undefined ? {} : { detail }),
      ...(retryable === undefined ? {} : { retryable }),
      ...(currentVersion === undefined ? {} : { currentVersion }),
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds })
    })
  }
}

async function readMiotsuToken(): Promise<string> {
  const fromEnvironment = process.env[TOKEN_ENV]?.trim()
  if (fromEnvironment) {
    return fromEnvironment
  }
  return readApiKeyFromStdin({
    name: 'a Miotsu integration token',
    pipeExample: `printf %s "$${TOKEN_ENV}" | kairo miotsu connect <url>`,
    maxLength: MAX_TOKEN_LENGTH
  })
}

function selection(flags: Flags): {
  installationId?: string
  apiOrigin?: string
  account?: string
} {
  return {
    ...stringArg(flags, 'installation', 'installationId'),
    ...stringArg(flags, 'origin', 'apiOrigin'),
    ...stringArg(flags, 'account')
  }
}
