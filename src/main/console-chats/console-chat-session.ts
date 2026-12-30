// Which of a bot's chats the console may show or act on, and the session running it now.
import type { Bot } from '../../shared/bot-types'
import type { BotChatRow } from '../../shared/bots/chats/bot-chat-row'
import { readBotChats } from '../runtime/rpc/methods/bots/chats/chat-list'
import { botChatForOpen } from '../runtime/rpc/methods/bots/chats/chat-reach'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type ConsoleChat = { row: BotChatRow; sessionId: string }

export type ConsoleChatRows = {
  /** Every chat but the ones teammates have with the bot: those stay between the two of them. */
  list: (bot: Bot) => Promise<BotChatRow[]>
  open: (bot: Bot, chatId: string) => Promise<ConsoleChat | null>
}

const isTeammates = ({ homeOf }: BotChatRow): boolean => homeOf !== undefined && homeOf !== 'owner'

export function consoleChatRows(runtime: OrcaRuntimeService): ConsoleChatRows {
  const list = async (bot: Bot) =>
    (await readBotChats(runtime, bot, null, true)).filter((row) => !isTeammates(row))
  return {
    list,
    open: async (bot, chatId) => {
      const row = (await list(bot)).find(({ id }) => id === chatId)
      const live = row && (await botChatForOpen(runtime, bot, chatId))
      return live ? { row, sessionId: live.sessionId } : null
    }
  }
}
