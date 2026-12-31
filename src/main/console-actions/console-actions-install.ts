import { KAIRO_CLOUD_CONFIGURED } from '../../shared/kairo-cloud-policy'
import { requireStructuredHost } from '../bots/chats/bot-chat-session'
import { botHomeFolder, localBotHomeFilesystem } from '../bots/workspaces/bot-home'
import { runChatAction, type ChatAction } from '../console-chats/console-chat-actions'
import { sendAsOwner } from '../console-chats/console-chat-message'
import { consoleChatRows } from '../console-chats/console-chat-session'
import { consoleChatWatches } from '../console-chats/console-chat-watches'
import { stopChat } from '../external-conversations/external-conversation-chat'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { consoleRpc } from './console-action-rpc'
import { runAutomationAction, type AutomationAction } from './console-automation-actions'
import { runBotAction, type BotAction } from './console-bot-actions'
import { answerQuestion } from './console-question-answer'
import { allowsConsole } from './console-action-groups'
import { consoleActionsOf, type ConsoleActions } from './console-actions'
import { consolePulls, isPullsAction } from '../console-pulls/console-pulls-install'
import type {
  ConsoleAction,
  ConsoleGroup
} from '../../../cloud/packages/connector-contract/src/console-action-messages'

const isAutomation = (action: ConsoleAction): action is AutomationAction =>
  action.do.startsWith('automation.')
const isChat = (action: ConsoleAction): action is ChatAction => action.do.startsWith('chat')

export function installConsoleActions(
  runtime: OrcaRuntimeService,
  store: Pick<RuntimeStore, 'getSettings'> &
    Parameters<typeof consolePulls>[1] &
    Required<Pick<RuntimeStore, 'listAutomations' | 'listAutomationRuns'>>
): ConsoleActions | undefined {
  // Only for Kairo Cloud, never for another connector service a build may name.
  if (!KAIRO_CLOUD_CONFIGURED) {
    return undefined
  }
  const rpc = consoleRpc(runtime)
  const bot = (botId: string) =>
    runtime.parts.bots.records.enabled()
      ? runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      : undefined
  const allowed = (group: ConsoleGroup) => allowsConsole(store.getSettings(), group)
  const rows = consoleChatRows(runtime)
  const bots = {
    rpc,
    bot,
    homeFolder: botHomeFolder,
    files: localBotHomeFilesystem,
    send: sendAsOwner(runtime, rows)
  }
  const host = () => requireStructuredHost(runtime)
  const watches = consoleChatWatches({
    bot,
    rows,
    host,
    cloud: () => runtime.parts.bots.getConnectorCloud(),
    allowed: () => allowed('bots')
  })
  const pulls = consolePulls(runtime, store)
  const automations = {
    rpc,
    bot,
    automations: () => store.listAutomations(),
    runs: (automationId: string) => store.listAutomationRuns(automationId),
    stopChat: async (sessionId: string) =>
      (await stopChat(getStructuredAgentSessionHost(), { sessionId })).outcome === 'accepted'
  }
  return consoleActionsOf({
    allowed,
    receipts: () => runtime.parts.orchestration.getOrchestrationDb(),
    run: (action, deliveryId) => {
      if (action.do === 'question.answer') {
        const items = runtime.parts.bots.botItems.store()
        const hasBot = (botId: string) => bot(botId) !== undefined
        return answerQuestion(
          {
            items,
            hasBot,
            changed: (item) => {
              runtime.parts.bots.botItems.changed([item])
              void runtime.parts.bots.botItems
                .sendOwedMail()
                .catch((error: unknown) =>
                  console.warn('[console-actions] mailing an answer failed', error)
                )
            }
          },
          action,
          deliveryId
        )
      }
      if (isPullsAction(action)) {
        return pulls(action, deliveryId)
      }
      if (isChat(action)) {
        return runChatAction({ bot, rows, watches, host }, action)
      }
      return isAutomation(action)
        ? runAutomationAction(automations, action, deliveryId)
        : runBotAction(bots, action satisfies BotAction)
    }
  })
}
