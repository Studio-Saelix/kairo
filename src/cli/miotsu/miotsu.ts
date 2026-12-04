import type {
  MiotsuConnectResult,
  MiotsuDisconnectResult,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../shared/miotsu/miotsu-credential-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import { printResult } from '../output/command-result-output'
import {
  formatMiotsuDisconnect,
  formatMiotsuStatus,
  formatMiotsuStatusList,
  formatMiotsuVerification
} from './miotsu-format'
import { selection, stringArg, throwOnFailure } from './miotsu-command-args'
import { MIOTSU_ISSUE_HANDLERS } from './miotsu-issue-handlers'
import { MIOTSU_OBJECTIVE_HANDLERS } from './miotsu-objective-handlers'

const TOKEN_ENV = 'KAIRO_MIOTSU_TOKEN'
const MAX_TOKEN_LENGTH = 4096

export const MIOTSU_HANDLERS: Record<string, CommandHandler> = {
  ...MIOTSU_ISSUE_HANDLERS,
  ...MIOTSU_OBJECTIVE_HANDLERS,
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
      result.ok
        ? formatMiotsuDisconnect(
            result.connection,
            result.revoked,
            result.credentialUnreadable === true
          )
        : ''
    )
  },
  'miotsu verify': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuVerifyResult>('miotsu.verify', selection(flags))
    throwOnFailure(response.result)
    printResult(response, json, (result) =>
      result.ok ? formatMiotsuVerification(result.verification) : ''
    )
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
