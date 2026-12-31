// Whether this host holds the connector connection: only a host the cloud can bring work to does.
import { CONSOLE_GROUPS } from '../console-actions/console-action-groups'
import type { ConsoleActions } from '../console-actions/console-actions'
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { botHasConnector, type Bot } from '../../shared/bot-types'
import type { ConnectorTrigger } from '../../shared/connectors/connector-cloud-contract'

/** A bot on Slack, Linear or GitHub or shared with people (sharing on), or a webhook rule the hello
 *  lists; other home-chat-only bots hear nothing. */
export function hostNeedsConnector(
  bots: readonly (Parameters<typeof botHasConnector>[0] & Pick<Bot, 'shares'>)[],
  triggers: readonly Pick<ConnectorTrigger, 'source'>[]
): boolean {
  return (
    bots.some(
      (bot) => botHasConnector(bot) || (teamSharingOn() && (bot.shares?.length ?? 0) > 0)
    ) || triggers.some((trigger) => trigger.source === 'webhook')
  )
}

/** Kairo Cloud's console reaches this host only over the connection, for any group its owner allows. */
export const consoleNeedsConnector = (actions: ConsoleActions | undefined): boolean =>
  CONSOLE_GROUPS.some((group) => actions?.allowed(group))
