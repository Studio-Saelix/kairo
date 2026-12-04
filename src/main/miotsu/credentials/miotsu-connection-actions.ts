import type {
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuStatusArgs,
  MiotsuStatusResult,
  MiotsuStoredConnection,
  MiotsuVerifyResult
} from '../../../shared/miotsu/miotsu-credential-types'
import { MIOTSU_IMPLEMENTED_CAPABILITIES } from '../../../shared/miotsu/miotsu-capabilities'
import { miotsuTokenDisplayPrefix } from '../../../shared/miotsu/miotsu-token-prefix'
import { requestMiotsuApi } from './miotsu-api-client'
import { MiotsuCredentialStoreError } from './miotsu-credential-store'
import { toMiotsuConnectionStatus } from './miotsu-connection-records'
import {
  confirmationMessage,
  connectionIdentity,
  connectionKey,
  invalidRequest,
  MIOTSU_REVOKE_PATH,
  MIOTSU_VERIFY_PATH,
  normalizeMiotsuAccount,
  storeFailure,
  verificationOf
} from './miotsu-connection-input'
import { resolveMiotsuTarget } from './miotsu-connection-target'
import { introspectMiotsuToken } from './miotsu-token-introspection'
import { verifiedAccessFromProjectsPage } from './miotsu-verified-access'
import type { MiotsuServiceContext } from './miotsu-service-context'

export async function statusMiotsu(
  context: MiotsuServiceContext,
  args: MiotsuStatusArgs = {}
): Promise<MiotsuStatusResult> {
  let account: string | undefined
  try {
    account = args.account === undefined ? undefined : normalizeMiotsuAccount(args.account)
  } catch (error) {
    return { ok: false, error: invalidRequest(error) }
  }
  try {
    const connections = (await context.store.listConnections()).filter(
      (connection) => account === undefined || connection.account === account
    )
    const statuses = await Promise.all(
      connections.map(async (connection) =>
        toMiotsuConnectionStatus(
          connection,
          await context.store.hasToken(connectionKey(connection))
        )
      )
    )
    return {
      ok: true,
      connections: statuses,
      credentialProtection: context.store.protection()
    }
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
}

export async function disconnectMiotsu(
  context: MiotsuServiceContext,
  args: MiotsuSelectionArgs = {}
): Promise<MiotsuDisconnectResult> {
  const target = await resolveMiotsuTarget(context, args)
  if (!target.ok) {
    return { ok: false, error: target.error, connectionKept: true, tokenDeleted: false }
  }
  const key = connectionKey(target.connection)
  let token: string | null
  try {
    token = await context.store.readToken(key)
  } catch (error) {
    if (!(error instanceof MiotsuCredentialStoreError) || error.code !== 'credential_unreadable') {
      return { ok: false, error: storeFailure(error), connectionKept: true, tokenDeleted: false }
    }
    let tokenDeleted = true
    try {
      await context.store.deleteToken(key)
    } catch {
      tokenDeleted = false
    }
    try {
      await context.store.deleteConnection(key)
    } catch (error) {
      return { ok: false, error: storeFailure(error), connectionKept: true, tokenDeleted }
    }
    return {
      ok: true,
      revoked: false,
      connection: connectionIdentity(target.connection),
      credentialUnreadable: true,
      ...(tokenDeleted ? {} : { tokenDeleted: false as const })
    }
  }
  if (token === null) {
    try {
      await context.store.deleteConnection(key)
    } catch (error) {
      return { ok: false, error: storeFailure(error), connectionKept: true, tokenDeleted: false }
    }
    return { ok: true, revoked: false, connection: connectionIdentity(target.connection) }
  }

  const revoke = await requestMiotsuApi({
    connection: target.connection,
    token,
    path: MIOTSU_REVOKE_PATH,
    method: 'DELETE',
    ...(context.apiTransport === undefined ? {} : { transport: context.apiTransport })
  })
  if (!revoke.ok) {
    let tokenDeleted = true
    try {
      await context.store.deleteToken(key)
    } catch {
      tokenDeleted = false
    }
    return {
      ok: false,
      error: {
        code: 'revocation_failed',
        message: tokenDeleted
          ? 'Miotsu did not confirm revocation. Kairo deleted the local sealed copy, but the token may still be valid on the server; revoke it manually.'
          : 'Miotsu did not confirm revocation and Kairo could not delete the local sealed copy. The token may still be valid on the server; revoke it manually.',
        ...(revoke.error.status === undefined ? {} : { status: revoke.error.status }),
        ...(revoke.error.detail === undefined ? {} : { detail: revoke.error.detail })
      },
      connectionKept: true,
      tokenDeleted
    }
  }
  let tokenDeleted = false
  try {
    await context.store.deleteToken(key)
    tokenDeleted = true
    await context.store.deleteConnection(key)
  } catch (error) {
    return { ok: false, error: storeFailure(error), connectionKept: true, tokenDeleted }
  }
  return { ok: true, revoked: true, connection: connectionIdentity(target.connection) }
}

export async function verifyMiotsu(
  context: MiotsuServiceContext,
  args: MiotsuSelectionArgs = {}
): Promise<MiotsuVerifyResult> {
  const target = await resolveMiotsuTarget(context, args)
  if (!target.ok) {
    return { ok: false, error: target.error }
  }
  const key = connectionKey(target.connection)
  let token: string | null
  try {
    token = await context.store.readToken(key)
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  if (token === null) {
    return {
      ok: false,
      error: {
        code: 'credential_missing',
        message: 'Kairo has no saved token for this Miotsu connection. Connect again.'
      }
    }
  }

  let known: MiotsuStoredConnection[]
  try {
    known = await context.store.listConnections()
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  const discovery = await context.discover({
    baseUrl: target.connection.manifestOrigin,
    allowLoopbackHttp: target.connection.loopbackHttp,
    confirmedApiOrigin: target.connection.confirmedApiOrigin,
    pinnedAuthentication: target.connection.authentication,
    implementedCapabilities: MIOTSU_IMPLEMENTED_CAPABILITIES,
    knownConnections: known.map((connection) => ({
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
  const refreshed = discovery.connection
  if (
    refreshed.key.installationId !== target.connection.installationId ||
    refreshed.apiOrigin !== target.connection.apiOrigin
  ) {
    return {
      ok: false,
      error: {
        code: 'discovery_failed',
        message:
          'Miotsu changed its installation identity or API origin. Reconnect before verifying.',
        detail: 'identity_conflict'
      }
    }
  }
  if (refreshed.authentication.status !== 'pinned') {
    return {
      ok: false,
      error: {
        code: 'authentication_unavailable',
        message: 'This Miotsu instance no longer advertises a supported integration token header.'
      }
    }
  }

  const probe = await requestMiotsuApi({
    connection: {
      apiBaseUrl: refreshed.apiBaseUrl,
      pinnedAddresses: refreshed.pinnedAddresses,
      authentication: refreshed.authentication.pin
    },
    token,
    path: MIOTSU_VERIFY_PATH,
    ...(context.apiTransport === undefined ? {} : { transport: context.apiTransport })
  })
  if (!probe.ok) {
    if (probe.error.code === 'reauth_required') {
      await context.store.deleteToken(key).catch(() => undefined)
    }
    return { ok: false, error: probe.error }
  }
  const access = verifiedAccessFromProjectsPage(refreshed.manifest, probe.json)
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
      apiBaseUrl: refreshed.apiBaseUrl,
      pinnedAddresses: refreshed.pinnedAddresses,
      authentication: refreshed.authentication.pin
    },
    token,
    context.apiTransport
  )
  if (!introspection.ok) {
    if (introspection.error.code === 'reauth_required') {
      await context.store.deleteToken(key).catch(() => undefined)
    }
    return introspection
  }
  const updated: MiotsuStoredConnection = {
    ...target.connection,
    apiBaseUrl: refreshed.apiBaseUrl,
    manifestOrigin: refreshed.manifestOrigin,
    webOrigin: refreshed.webOrigin,
    loopbackHttp: refreshed.loopbackHttp,
    authentication: refreshed.authentication.pin,
    pinnedAddresses: refreshed.pinnedAddresses,
    manifest: refreshed.manifest,
    scopes: introspection.snapshot.scopes,
    projectIds: introspection.snapshot.projectIds,
    level: access.level,
    tokenPrefix: target.connection.tokenPrefix ?? miotsuTokenDisplayPrefix(token),
    expiresAt:
      introspection.snapshot.expiresAt === undefined
        ? target.connection.expiresAt
        : introspection.snapshot.expiresAt,
    lastVerifiedAt: new Date(context.now()).toISOString()
  }
  try {
    await context.store.saveConnection(updated)
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  return { ok: true, verification: verificationOf(updated) }
}
