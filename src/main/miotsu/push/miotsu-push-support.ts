import type { Bot } from '../../../shared/bot-types'
import type { MiotsuPushBot } from '../../../shared/miotsu/miotsu-push-types'
import { MIOTSU_PUSH_MAX_BOTS } from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import { systemMiotsuDiscoveryTransport } from '../discovery/miotsu-discovery-fetch'
import { openMiotsuEventStream } from './miotsu-push-api'
import type { MiotsuPushOpenInput } from './miotsu-push-service'

export function miotsuPushBotRoster(
  bots: readonly Pick<Bot, 'id' | 'name' | 'agent'>[]
): readonly MiotsuPushBot[] {
  return bots.slice(0, MIOTSU_PUSH_MAX_BOTS).map((bot) => ({
    id: bot.id,
    name: bot.name,
    ...(typeof bot.agent === 'string' && bot.agent.length > 0 ? { agent: bot.agent } : {})
  }))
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
