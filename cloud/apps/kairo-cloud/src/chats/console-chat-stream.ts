import { randomUUID } from 'node:crypto'
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { CONSOLE_CHAT_BEAT_MS } from '@orca-cloud/connector-contract'
import {
  findConsoleAction,
  newActionId,
  queueConsoleAction
} from '../actions/console-action-store.js'
import type { ConsoleAnswers } from '../actions/console-answers.js'
import { findActionHost } from '../console/console-read-store.js'
import { isConsoleSessionLive } from '../console/console-store.js'
import type { Database } from '../db/pool.js'
import type { ChatChange, ChatWatch, ConsoleChatRelay } from './console-chat-relay.js'

const MAX_CHATS_PER_ACCOUNT = 20
const TICK_MS = CONSOLE_CHAT_BEAT_MS
// A host that says nothing for this long lost the chat, so it's asked once more.
const QUIET_MS = 3 * CONSOLE_CHAT_BEAT_MS

const AskedSchema = z.object({
  machine: z.string().min(1).max(200),
  bot: z.string().min(1).max(200),
  chat: z.string().min(1).max(512).optional()
})

/** Why a page shows no chat, or that it does. */
export type ConsoleChatStatus = 'asking' | 'live' | 'away' | 'too_old' | 'switched_off' | 'gone'

export type ConsoleChatStreamDeps = Readonly<{
  db: Database
  encryptionKey: Buffer
  relay: ConsoleChatRelay
  answers: ConsoleAnswers
  shutdown?: AbortSignal | undefined
  now?: () => number
  tickMs?: number
}>

/** One chat as its host sends it, for as long as the page has it open. Nothing of it is stored. */
export function consoleChatStream(
  deps: ConsoleChatStreamDeps
): (c: Context, session: { id: string; accountId: string }) => Response {
  const { db, relay, shutdown } = deps
  const { now } = relay
  const tickMs = deps.tickMs ?? TICK_MS
  const open = new Map<string, number>()

  /** Asks the host for the chat. Null once it was asked and may answer. */
  const ask = async ({ id: watchId, asked }: ChatWatch): Promise<ConsoleChatStatus | null> => {
    const { accountId, machineId, botId, chatId } = asked
    const id = newActionId()
    const answer = deps.answers.wait(id, tickMs, shutdown)
    const queued = await db.withTransaction(async (tx) =>
      queueConsoleAction(tx, deps.encryptionKey, {
        accountId,
        machineId,
        id,
        requestId: randomUUID(),
        action: { do: 'chat.open', botId, ...(chatId === undefined ? {} : { chatId }), watchId },
        now: deps.now?.() ?? Date.now()
      })
    )
    if (queued.kind !== 'enqueued') {
      deps.answers.settled(id)
      return queued.kind === 'refused' ? 'switched_off' : null
    }
    await answer
    const action = await findConsoleAction(db, accountId, machineId, { id })
    if (action?.state !== 'refused') {
      return null
    }
    return action.reason === 'switched_off'
      ? 'switched_off'
      : action.reason === 'not_found'
        ? 'gone'
        : null
  }

  return (c, { id: sessionId, accountId }) => {
    const parsed = AskedSchema.safeParse(c.req.query())
    const streams = open.get(accountId) ?? 0
    if (!parsed.success) {
      return c.body(null, 400)
    }
    if (shutdown?.aborted || streams >= MAX_CHATS_PER_ACCOUNT) {
      return c.body(null, 503)
    }
    open.set(accountId, streams + 1)
    const { machine: machineId, bot: botId, chat: chatId } = parsed.data
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      let changes: ChatChange[] = []
      let said: ConsoleChatStatus | null = null
      // Set once nothing more comes from this chat.
      let ended: ConsoleChatStatus | null = null
      let wake = (): void => {}
      const { watch, close } = relay.open({ accountId, machineId, botId, chatId }, (change) => {
        ended = change.ended ?? ended
        changes.push(change)
        wake()
      })
      const stop = (): void => {
        stream.abort()
        wake()
      }
      stream.onAbort(() => wake())
      shutdown?.addEventListener('abort', stop, { once: true })

      const say = async (status: ConsoleChatStatus): Promise<void> => {
        if (status !== said) {
          said = status
          await stream.writeSSE({ event: 'status', data: status })
        }
      }
      const statusNow = async (): Promise<ConsoleChatStatus> => {
        const host = await findActionHost(db, accountId, machineId)
        if (host === null) {
          return 'gone'
        }
        if (!host.isOnline) {
          return 'away'
        }
        if (!host.takes('bots')) {
          return 'switched_off'
        }
        if (!host.showsChats) {
          return 'too_old'
        }
        if (now() - watch.heardAt < QUIET_MS) {
          return 'live'
        }
        // Another page with this chat open may have asked already.
        if (now() - watch.askedAt >= QUIET_MS) {
          watch.askedAt = now()
          void ask(watch).then(
            (why) => {
              ended = why
              wake()
            },
            () => {
              watch.askedAt = 0
            }
          )
        }
        return 'asking'
      }
      const sendChanges = async (): Promise<void> => {
        const sending = changes.filter((change) => change.ended === undefined)
        changes = []
        for (const change of sending) {
          await say('live')
          await stream.writeSSE({ event: 'chat', data: JSON.stringify(change) })
        }
      }
      const changed = (ms: number): Promise<void> =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, ms)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })

      try {
        while (!stream.aborted && !stream.closed && (await isConsoleSessionLive(db, sessionId))) {
          await say(await statusNow())
          await stream.write(': still here\n\n')
          // What the host sends goes straight on; the checks above come round on their own time.
          for (let left = tickMs; left > 0 && !stream.aborted && ended === null;) {
            const since = now()
            if (changes.length === 0) {
              await changed(left)
            }
            await sendChanges()
            left -= Math.max(1, now() - since)
          }
          if (ended !== null) {
            await say(ended)
            return
          }
        }
      } finally {
        close()
        shutdown?.removeEventListener('abort', stop)
        const left = (open.get(accountId) ?? 1) - 1
        if (left === 0) {
          open.delete(accountId)
        } else {
          open.set(accountId, left)
        }
      }
    })
  }
}
