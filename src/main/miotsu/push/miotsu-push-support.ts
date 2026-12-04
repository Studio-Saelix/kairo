import type { Bot } from '../../../shared/bot-types'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import type { MiotsuPushStore } from './miotsu-push-store'
import { miotsuPushConnectionKey } from './miotsu-push-store'
import type { MiotsuPushBot } from '../../../shared/miotsu/miotsu-push-types'
import { MIOTSU_PUSH_MAX_BOTS } from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import { systemMiotsuDiscoveryTransport } from '../discovery/miotsu-discovery-fetch'
import { openMiotsuEventStream } from './miotsu-push-api'
import type { MiotsuPushOpenInput } from './miotsu-push-service-types'

export function miotsuPushBotRoster(
  bots: readonly Pick<Bot, 'id' | 'name' | 'agent'>[]
): readonly MiotsuPushBot[] {
  return bots.slice(0, MIOTSU_PUSH_MAX_BOTS).map((bot) => ({
    id: bot.id,
    name: bot.name,
    ...(typeof bot.agent === 'string' && bot.agent.length > 0 ? { agent: bot.agent } : {})
  }))
}

export function describeConnections(connections: readonly MiotsuStoredConnection[]): string {
  return connections
    .map(
      (connection) =>
        `${connection.account} at ${connection.apiOrigin} (${connection.installationId.slice(0, 8)})`
    )
    .join(', ')
}

export function unavailableMessage(
  reason:
    | 'credential-missing'
    | 'not-verified'
    | 'profile-missing'
    | 'profile-version-unsupported'
    | 'capability-missing'
    | 'scope-missing'
): string {
  switch (reason) {
    case 'credential-missing':
      return 'Kairo has no saved Miotsu token for this connection.'
    case 'not-verified':
      return 'Verify the Miotsu connection before Kairo receives builds.'
    case 'profile-missing':
      return 'This Miotsu instance does not advertise the execution profile.'
    case 'profile-version-unsupported':
      return 'This Miotsu instance advertises an execution profile version Kairo does not support.'
    case 'capability-missing':
      return 'This Miotsu instance does not advertise objectives.push.'
    case 'scope-missing':
      return 'The Miotsu token does not grant objectives:read and objectives:claim.'
  }
}

export function openProductionStream(
  access: MiotsuReaderAccess,
  input: MiotsuPushOpenInput & { deliveryId: string }
) {
  return openMiotsuEventStream(access, input, systemMiotsuDiscoveryTransport)
}

export async function readPushToken(
  store: Pick<MiotsuCredentialStore, 'readToken'>,
  connection: MiotsuStoredConnection
): Promise<string | null> {
  try {
    return await store.readToken({
      installationId: connection.installationId,
      apiOrigin: connection.apiOrigin,
      account: connection.account
    })
  } catch {
    return null
  }
}

export async function pushConnectionStillPresent(
  store: Pick<MiotsuCredentialStore, 'listConnections'>,
  connection: MiotsuStoredConnection
): Promise<boolean> {
  const key = miotsuPushConnectionKey(connection)
  const connections = await store.listConnections().catch(() => [])
  return connections.some((entry) => miotsuPushConnectionKey(entry) === key)
}

export async function safePushDeliveryId(
  store: Pick<MiotsuPushStore, 'deliveryId'>
): Promise<string> {
  return store.deliveryId().catch(() => 'kairo-unavailable')
}
