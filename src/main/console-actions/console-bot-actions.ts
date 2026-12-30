import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import {
  CONSOLE_ACTION_LIMITS,
  type ConsoleAction,
  type ConsoleBot
} from '../../../cloud/packages/connector-contract/src/console-action-messages'
import type { BotHomeFilesystem } from '../bots/workspaces/bot-home'
import { refusedBecause, type ConsoleOutcome } from '../lib/console-action-outcome'
import type { ConsoleRpc } from './console-action-rpc'

export type BotAction = Extract<ConsoleAction, { do: `bot.${string}` }>

export type ConsoleBotDeps = {
  rpc: ConsoleRpc
  bot: (botId: string) => Bot | undefined
  homeFolder: (bot: Bot) => string
  files: Pick<BotHomeFilesystem, 'readText' | 'replaceText'>
  /** A chat's turn, as its owner typed it; settles once the chat has the message. */
  send: (bot: Bot, message: Extract<BotAction, { do: 'bot.message' }>) => Promise<ConsoleOutcome>
}

const PURPOSE_FILE = 'SOUL.md'
const versionOf = (text: string): string => createHash('sha256').update(text).digest('hex')

export async function runBotAction(
  deps: ConsoleBotDeps,
  action: BotAction
): Promise<ConsoleOutcome> {
  const bot = deps.bot(action.botId)
  if (!bot) {
    return refusedBecause('not_found')
  }
  switch (action.do) {
    case 'bot.message':
      return deps.send(bot, action)
    case 'bot.pause':
      return deps.rpc('bots.update', { botId: bot.id, updates: { paused: action.paused } })
    case 'bot.open': {
      const text = await purposeOf(deps, bot)
      return text.length > CONSOLE_ACTION_LIMITS.document
        ? refusedBecause('too_long')
        : { ok: true, answer: { bot: opened(bot, text) } }
    }
    case 'bot.update':
      return update(deps, action, bot)
  }
}

const purposePath = (deps: ConsoleBotDeps, bot: Bot): string =>
  join(deps.homeFolder(bot), PURPOSE_FILE)

async function purposeOf(deps: ConsoleBotDeps, bot: Bot): Promise<string> {
  const text = await deps.files.readText(purposePath(deps, bot))
  if (text === null) {
    throw new Error('The bot’s purpose could not be read.')
  }
  return text
}

const opened = ({ name, notifications }: Bot, text: string): ConsoleBot => ({
  name,
  notifications,
  purpose: { text, version: versionOf(text) }
})

async function update(
  deps: ConsoleBotDeps,
  action: Extract<BotAction, { do: 'bot.update' }>,
  bot: Bot
): Promise<ConsoleOutcome> {
  const { name, notifications, purpose } = action
  if (purpose) {
    // Its purpose is written by the bot itself too, so a stale edit never replaces what it added.
    const now = await purposeOf(deps, bot)
    if (
      versionOf(now) !== purpose.version ||
      !(await deps.files.replaceText(purposePath(deps, bot), now, purpose.text))
    ) {
      return refusedBecause('changed', { bot: opened(bot, await purposeOf(deps, bot)) })
    }
  }
  if (name === undefined && notifications === undefined) {
    return { ok: true }
  }
  return deps.rpc('bots.update', {
    botId: bot.id,
    updates: { ...(name ? { name } : {}), ...(notifications ? { notifications } : {}) }
  })
}
