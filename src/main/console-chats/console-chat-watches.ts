// The chats Kairo Cloud's pages have open now. A page that reconnects asks under a new id, so the
// oldest makes way past the limit; the cloud's answer ends every other one.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { refusedBecause, type ConsoleOutcome } from '../console-actions/console-action-outcome'
import type { ConsoleChatRows } from './console-chat-session'
import { ConsoleChatWatch, type FollowedChat } from './console-chat-watch'

const MOST_WATCHES = 8

type ChatWatchHost = Pick<StructuredAgentSessionHost, 'subscribe'> & {
  mutations: Pick<StructuredAgentSessionHost['mutations'], 'readOptions'>
}

export type ConsoleChatWatchesDeps = {
  bot: (botId: string) => Bot | undefined
  rows: ConsoleChatRows
  host: () => Promise<ChatWatchHost>
  cloud: () => Pick<ConnectorCloud, 'call' | 'signedInAccount'> | null
  allowed: () => boolean
}

export type ConsoleChatWatches = {
  open: (asked: { botId: string; chatId?: string; watchId: string }) => Promise<ConsoleOutcome>
}

export function consoleChatWatches(deps: ConsoleChatWatchesDeps): ConsoleChatWatches {
  const watches = new Map<string, ConsoleChatWatch>()

  const read = async (botId: string, chatId?: string): Promise<FollowedChat | null> => {
    const bot = deps.bot(botId)
    if (!bot) {
      return null
    }
    const chats = await deps.rows.list(bot)
    // Its owner's messages go to its home chat, which is there once the first one was sent.
    const id = chatId ?? chats.find(({ home }) => home)?.id
    if (id === undefined) {
      return { sessionId: null, facts: { chatId: null, title: null, chats, options: null } }
    }
    const chat = await deps.rows.open(bot, id)
    if (!chat) {
      return null
    }
    const { sessionId, row } = chat
    const options = await (await deps.host()).mutations.readOptions(sessionId).catch(() => null)
    return { sessionId, facts: { chatId: id, title: row.title, chats, options } }
  }

  return {
    open: async ({ botId, chatId, watchId }) => {
      const account = deps.cloud()?.signedInAccount() ?? null
      if (account === null || !(await read(botId, chatId))) {
        return refusedBecause('not_found')
      }
      if (watches.has(watchId)) {
        return { ok: true }
      }
      const oldest = watches.size >= MOST_WATCHES ? [...watches.values()][0] : undefined
      oldest?.stop()
      const watch = new ConsoleChatWatch({
        watchId,
        account,
        cloud: deps.cloud,
        allowed: deps.allowed,
        chat: () => read(botId, chatId),
        follow: async (sessionId, emit, end) =>
          (await deps.host()).subscribe({
            id: `console-chat:${watchId}`,
            sessionId,
            emit,
            end,
            // Text as it is written, without the app's own way of appending to it.
            liveTextViewer: `console-chat:${watchId}`,
            liveTextShown: true,
            holdsTextBase: () => true
          }),
        onStopped: () => {
          watches.delete(watchId)
        }
      })
      watches.set(watchId, watch)
      void watch
        .run()
        .catch((error: unknown) => console.warn('[console-chats] following a chat failed', error))
      return { ok: true }
    }
  }
}
