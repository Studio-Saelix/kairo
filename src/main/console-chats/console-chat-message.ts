import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import type { Bot } from '../../shared/bot-types'
import type { Delivered } from '../bots/chats/bot-chat-delivery'
import {
  requireStructuredHost,
  runtimeBotChats,
  type BotRunFields
} from '../bots/chats/bot-chat-session'
import { refusedBecause, type ConsoleOutcome } from '../console-actions/console-action-outcome'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { sendQueuedNow } from './console-chat-actions'
import type { ConsoleChatRows } from './console-chat-session'

const SAID_WITHIN_MS = 5_000

type Message = Extract<ConsoleAction, { do: 'bot.message' }>

/** Settles once the chat has the message; its answer comes in its own time. */
export function sendAsOwner(runtime: OrcaRuntimeService, rows: Pick<ConsoleChatRows, 'open'>) {
  return async (bot: Bot, { chatId, text, now }: Message): Promise<ConsoleOutcome> => {
    const chat = chatId === undefined ? null : await rows.open(bot, chatId)
    if (chatId !== undefined && (!chat || (chat.row.closed && !chat.row.home))) {
      return refusedBecause('not_found')
    }
    const chats = runtimeBotChats(runtime)
    const send = (run: BotRunFields): Promise<Delivered> =>
      chat && !chat.row.home
        ? chats.sendToSession(bot.id, chat.sessionId, text, run)
        : chats.sendToChat(bot.id, 'owner', text, undefined, run)
    return new Promise((resolve, reject) => {
      const said = () => resolve({ ok: true })
      const run = {
        messageId: mintAgentSessionOperationId(Date.now()),
        // An agent that has to start first can take a minute, and the chat has the message already.
        admitted: () => (now ? void setTimeout(said, SAID_WITHIN_MS) : said())
      }
      send(run)
        .then(async ({ sessionId, outcome }) => {
          if (outcome.kind === 'refused') {
            throw new Error('The chat refused the message.')
          }
          if (now && outcome.kind === 'queued') {
            const host = await requireStructuredHost(runtime)
            // It is in the chat either way: it waits for the next step where it can't be read now.
            await sendQueuedNow(host, sessionId, outcome.queued.messageId)
          }
          said()
        })
        .catch(reject)
    })
  }
}
