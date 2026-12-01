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
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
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
  'miotsu issue get': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuIssueGetResult>('miotsu.issue.get', {
      issue: getRequiredStringFlag(flags, 'issue'),
      ...selection(flags)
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
  'miotsu issue comments': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuIssueCommentsResult>('miotsu.issue.comments', {
      issue: getRequiredStringFlag(flags, 'issue'),
      ...stringArg(flags, 'since', 'createdSince'),
      ...numberArg(flags, 'limit'),
      ...stringArg(flags, 'cursor'),
      ...numberArg(flags, 'max-pages', 'maxPages'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuCommentsResult)
  },
  'miotsu issue context': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuIssueContextResult>('miotsu.issue.context', {
      issue: getRequiredStringFlag(flags, 'issue'),
      ...stringArg(flags, 'project'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, (result) => (result.ok ? formatMiotsuContext(result) : ''))
  }
}

function stringArg(flags: Flags, name: string, key = name): Record<string, string> {
  const value = getOptionalStringFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

function numberArg(flags: Flags, name: string, key = name): Record<string, number> {
  const value = getOptionalPositiveIntegerFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

function throwOnFailure(result: { ok: true } | { ok: false; error: MiotsuCredentialError }): void {
  if (!result.ok) {
    throw new RuntimeClientError(result.error.code, result.error.message)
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
