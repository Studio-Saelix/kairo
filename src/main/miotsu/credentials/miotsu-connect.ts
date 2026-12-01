import { MIOTSU_IMPLEMENTED_CAPABILITIES } from '../../../shared/miotsu/miotsu-capabilities'
import { sameMiotsuAuthenticationPin } from '../../../shared/miotsu/miotsu-authentication'
import { miotsuCredentialKey } from '../../../shared/miotsu/miotsu-credential-key'
import type {
  MiotsuConnectArgs,
  MiotsuConnectResult,
  MiotsuCredentialKey,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuAuthenticationPin,
  MiotsuConnection
} from '../../../shared/miotsu/miotsu-connection-types'
import { parseOrigin } from '../../../shared/saelix-connect/discovery-url'
import { requestMiotsuApi } from './miotsu-api-client'
import { toMiotsuConnectionStatus } from './miotsu-connection-records'
import { introspectMiotsuToken, type MiotsuTokenSnapshot } from './miotsu-token-introspection'
import { verifiedAccessFromProjectsPage } from './miotsu-verified-access'
import {
  confirmationMessage,
  invalidRequest,
  MIOTSU_VERIFY_PATH,
  normalizeMiotsuAccount,
  normalizeMiotsuExpiry,
  normalizeMiotsuToken,
  storeFailure
} from './miotsu-connection-input'
import type { MiotsuServiceContext } from './miotsu-service-context'
import type { MiotsuVerifiedAccess } from './miotsu-verified-access'
import { miotsuTokenDisplayPrefix } from '../../../shared/miotsu/miotsu-token-prefix'

export async function connectMiotsu(
  context: MiotsuServiceContext,
  args: MiotsuConnectArgs
): Promise<MiotsuConnectResult> {
  let account: string
  let token: string
  let expiresAt: string | null
  try {
    account = normalizeMiotsuAccount(args.account)
    token = normalizeMiotsuToken(args.token)
    expiresAt = normalizeMiotsuExpiry(args.expiresAt, context.now())
  } catch (error) {
    return { ok: false, error: invalidRequest(error) }
  }
  const refusal = context.store.storageRefusal()
  if (refusal !== null) {
    return {
      ok: false,
      error: {
        code: 'keychain_unavailable',
        message: `Kairo will not save the Miotsu token: ${refusal}`
      }
    }
  }

  let existing: MiotsuStoredConnection[]
  try {
    existing = await context.store.listConnections()
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  const baseOrigin = parseOrigin(args.baseUrl)
  const previousConnection = existing.find(
    (connection) =>
      connection.account === account &&
      (connection.manifestOrigin === baseOrigin || connection.apiOrigin === baseOrigin)
  )
  const pinned = previousConnection?.authentication

  const discovery = await context.discover({
    baseUrl: args.baseUrl,
    ...(args.allowLoopbackHttp === undefined ? {} : { allowLoopbackHttp: args.allowLoopbackHttp }),
    ...(args.confirmApiOrigin === undefined ? {} : { confirmedApiOrigin: args.confirmApiOrigin }),
    ...(pinned === undefined ? {} : { pinnedAuthentication: pinned }),
    ...(args.confirmAuthentication === undefined
      ? {}
      : { confirmedAuthentication: args.confirmAuthentication }),
    implementedCapabilities: MIOTSU_IMPLEMENTED_CAPABILITIES,
    knownConnections: existing.map((connection) => ({
      installationId: connection.installationId,
      apiOrigin: connection.apiOrigin
    })),
    ...(context.discoveryTransport === undefined ? {} : { transport: context.discoveryTransport })
  })

  if (discovery.status === 'failed') {
    return {
      ok: false,
      error: {
        code: 'discovery_failed',
        message: discovery.error.message,
        detail: discovery.error.code
      }
    }
  }
  if (discovery.status === 'confirmation_required') {
    return {
      ok: false,
      error: {
        code: 'confirmation_required',
        message: confirmationMessage(discovery.pending),
        confirmations: discovery.pending
      }
    }
  }
  const connection = discovery.connection
  const authentication = connection.authentication
  if (authentication.status !== 'pinned') {
    return {
      ok: false,
      error: {
        code: 'authentication_unavailable',
        message: 'This Miotsu instance does not advertise a supported integration token header.'
      }
    }
  }
  const previous = existing.find(
    (entry) =>
      entry.installationId === connection.key.installationId &&
      entry.apiOrigin === connection.key.apiOrigin &&
      entry.account === account
  )
  if (
    previous !== undefined &&
    !sameMiotsuAuthenticationPin(previous.authentication, authentication.pin) &&
    args.confirmAuthentication !== true
  ) {
    return {
      ok: false,
      error: {
        code: 'confirmation_required',
        message:
          'Miotsu changed its authentication header. Re-run with explicit confirmation before sending a token.',
        confirmations: [
          { kind: 'authentication', pinned: previous.authentication, next: authentication.pin }
        ]
      }
    }
  }

  const probe = await requestMiotsuApi({
    connection: {
      apiBaseUrl: connection.apiBaseUrl,
      pinnedAddresses: connection.pinnedAddresses,
      authentication: authentication.pin
    },
    token,
    path: MIOTSU_VERIFY_PATH,
    ...(context.apiTransport === undefined ? {} : { transport: context.apiTransport })
  })
  if (!probe.ok) {
    return { ok: false, error: probe.error }
  }
  const access = verifiedAccessFromProjectsPage(connection.manifest, probe.json)
  if (access === null) {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'The Miotsu API did not return the project page verification expects.',
        status: probe.status
      }
    }
  }
  const introspection = await introspectMiotsuToken(
    {
      apiBaseUrl: connection.apiBaseUrl,
      pinnedAddresses: connection.pinnedAddresses,
      authentication: authentication.pin
    },
    token,
    context.apiTransport
  )
  if (!introspection.ok) {
    return introspection
  }

  const now = new Date(context.now()).toISOString()
  const record = storedConnection(
    connection,
    account,
    authentication.pin,
    now,
    expiresAt,
    miotsuTokenDisplayPrefix(token),
    access,
    introspection.snapshot,
    connection.apiOrigin === connection.manifestOrigin || args.confirmApiOrigin === true
  )
  try {
    await context.store.saveToken(record.key, token)
    try {
      await context.store.saveConnection(record.connection)
    } catch (error) {
      await context.store.deleteToken(record.key).catch(() => undefined)
      throw error
    }
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  return { ok: true, status: toMiotsuConnectionStatus(record.connection, true) }
}

function storedConnection(
  connection: MiotsuConnection,
  account: string,
  pin: MiotsuAuthenticationPin,
  now: string,
  expiresAt: string | null,
  tokenPrefix: string | null,
  access: MiotsuVerifiedAccess,
  snapshot: MiotsuTokenSnapshot,
  confirmedApiOrigin: boolean
): { key: MiotsuCredentialKey; connection: MiotsuStoredConnection } {
  const key = miotsuCredentialKey(connection.key.installationId, connection.apiOrigin, account)
  return {
    key,
    connection: {
      version: 1,
      installationId: connection.key.installationId,
      apiOrigin: connection.apiOrigin,
      account,
      apiBaseUrl: connection.apiBaseUrl,
      manifestOrigin: connection.manifestOrigin,
      webOrigin: connection.webOrigin,
      loopbackHttp: connection.loopbackHttp,
      confirmedApiOrigin,
      authentication: pin,
      pinnedAddresses: connection.pinnedAddresses,
      level: access.level,
      scopes: snapshot.scopes,
      projectIds: snapshot.projectIds,
      tokenPrefix,
      // The snapshot's expiry wins, including an explicit null; only an absent field falls back.
      expiresAt: snapshot.expiresAt === undefined ? expiresAt : snapshot.expiresAt,
      connectedAt: now,
      lastVerifiedAt: now,
      manifest: connection.manifest
    }
  }
}
