import { KAIRO_CLOUD_CONFIGURED } from '../../shared/kairo-cloud-policy'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { runtimeBotChats } from '../bots/bot-chat-session'
import { botHomeFolder, localBotHomeFilesystem } from '../bots/bot-home'
import { stopChat } from '../external-conversations/external-conversation-chat'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { consoleRpc } from './console-action-rpc'
import { runAutomationAction, type AutomationAction } from './console-automation-actions'
import { runBotAction, type BotAction } from './console-bot-actions'
import { answerQuestion } from './console-question-answer'
import { consoleActionsOf, type ConsoleActions } from './console-actions'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'

const isAutomation = (action: ConsoleAction): action is AutomationAction =>
  action.do.startsWith('automation.')

export function installConsoleActions(
  runtime: OrcaRuntimeService,
  store: Pick<RuntimeStore, 'getSettings'> &
    Required<Pick<RuntimeStore, 'listAutomations' | 'listAutomationRuns'>>
): ConsoleActions | undefined {
  // Only for Kairo Cloud, never for another connector service a build may name.
  if (!KAIRO_CLOUD_CONFIGURED) {
    return undefined
  }
  const rpc = consoleRpc(runtime)
  const bot = (botId: string) =>
    runtime.bots.enabled() ? runtime.bots.list().find((entry) => entry.id === botId) : undefined
  const bots = {
    rpc,
    bot,
    homeFolder: botHomeFolder,
    files: localBotHomeFilesystem,
    sendToChat: (botId: string, text: string) => sendAsOwner(runtime, botId, text)
  }
  const automations = {
    rpc,
    bot,
    automations: () => store.listAutomations(),
    runs: (automationId: string) => store.listAutomationRuns(automationId),
    stopChat: async (sessionId: string) =>
      (await stopChat(getStructuredAgentSessionHost(), { sessionId })).outcome === 'accepted'
  }
  return consoleActionsOf({
    allowed: () => store.getSettings().consoleBotActionsEnabled === true,
    receipts: () => runtime.getOrchestrationDb(),
    run: (action, deliveryId) => {
      if (action.do === 'question.answer') {
        const items = runtime.botItems.store()
        const hasBot = (botId: string) => bot(botId) !== undefined
        return answerQuestion(
          {
            items,
            hasBot,
            changed: (item) => {
              runtime.botItems.changed([item])
              void runtime.botItems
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
      return isAutomation(action)
        ? runAutomationAction(automations, action, deliveryId)
        : runBotAction(bots, action satisfies BotAction)
    }
  })
}

/** Settles once the bot's chat has the message; its answer comes in its own time. */
function sendAsOwner(runtime: OrcaRuntimeService, botId: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    runtimeBotChats(runtime)
      .sendToChat(botId, 'owner', text, undefined, {
        messageId: mintAgentSessionOperationId(Date.now()),
        admitted: () => resolve()
      })
      .then(({ outcome }) => {
        if (outcome.kind === 'refused') {
          reject(new Error('The chat refused the message.'))
        } else {
          resolve()
        }
      }, reject)
  })
}
