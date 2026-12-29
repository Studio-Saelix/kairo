import type { ConsoleChatItem, ConsoleChatState } from '@orca-cloud/connector-contract'
import { useCallback, useEffect, useState } from 'react'
import type { ConsoleChatStatus } from '../src/chats/console-chat-stream.js'
import type { ChatChange } from '../src/chats/console-chat-relay.js'
import type { Target } from './console-routes.js'

// How long a page nobody looks at keeps a chat open.
const HIDDEN_FOR_MS = 5 * 60_000
const RETRY_MS = 15_000

/** Steps a chat went back past. The computer forgets them, so only this page still has them. */
export type SetAside = Readonly<{ afterId: string | null; items: readonly ConsoleChatItem[] }>

export type OpenChat = Readonly<{
  status: ConsoleChatStatus
  state: ConsoleChatState | null
  items: readonly ConsoleChatItem[]
  aside: readonly SetAside[]
  /** Keeps what comes from this item on, once the computer has gone back to before it. */
  setAside: (fromId: string) => void
}>

type Held = Pick<OpenChat, 'status' | 'state' | 'items' | 'aside'> & {
  /** What the chat was asked to go back to just before. */
  wentBackTo: string | null
}
const NOTHING: Held = { status: 'asking', state: null, items: [], aside: [], wentBackTo: null }

/** What a page holds after one more message, with the steps the chat has just gone back past. */
function take(held: Held, change: ChatChange): Held {
  const next = mergeChat(held, change)
  const from = held.items.findIndex(({ id }) => id === held.wentBackTo)
  if (from === -1 || next.items.some(({ id }) => id === held.wentBackTo)) {
    return { ...held, ...next }
  }
  const dropped = { afterId: next.items.at(-1)?.id ?? null, items: held.items.slice(from) }
  return { ...held, ...next, aside: [...held.aside, dropped], wentBackTo: null }
}

/** What a chat holds after one more message about it. */
export function mergeChat(
  held: Pick<Held, 'state' | 'items'>,
  change: ChatChange
): Pick<Held, 'state' | 'items'> {
  const known = new Map(change.whole ? [] : held.items.map((item) => [item.id, item]))
  for (const item of change.items) {
    known.set(item.id, item)
  }
  const order = change.order ?? held.items.map(({ id }) => id)
  return {
    state: change.state ?? held.state,
    items: order.flatMap((id) => known.get(id) ?? [])
  }
}

function useIsSeen(): boolean {
  const [isSeen, setSeen] = useState(true)
  useEffect(() => {
    let timer = 0
    const look = (): void => {
      window.clearTimeout(timer)
      if (document.hidden) {
        timer = window.setTimeout(() => setSeen(false), HIDDEN_FOR_MS)
      } else {
        setSeen(true)
      }
    }
    document.addEventListener('visibilitychange', look)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [])
  return isSeen
}

/**
 * One of a bot's chats, live from its computer for as long as this shows it. `canShow` starts it over
 * when the computer's owner turns changes from Kairo Cloud on or off.
 */
export function useOpenChat(
  { machineId, id: botId }: Target,
  chatId: string | null,
  { isOpen, canShow }: { isOpen: boolean; canShow: boolean }
): OpenChat {
  const [held, setHeld] = useState<Held>(NOTHING)
  const [isRefused, setRefused] = useState(false)
  const isSeen = useIsSeen()
  const isWatching = isOpen && isSeen
  const key = JSON.stringify([machineId, botId, chatId])
  const [shownKey, setShownKey] = useState(key)
  if (shownKey !== key) {
    setShownKey(key)
    setHeld(NOTHING)
    setRefused(false)
  }

  useEffect(() => {
    if (!isWatching || isRefused) {
      return
    }
    const query = new URLSearchParams({
      machine: machineId,
      bot: botId,
      ...(chatId === null ? {} : { chat: chatId })
    })
    const source = new EventSource(`/admin/api/chat?${query}`)
    source.addEventListener('status', ({ data }: MessageEvent<ConsoleChatStatus>) => {
      setHeld((now) => ({ ...now, status: data }))
      if (data === 'gone' || data === 'switched_off') {
        source.close()
      }
    })
    source.addEventListener('chat', ({ data }: MessageEvent<string>) => {
      const change = JSON.parse(data) as ChatChange
      setHeld((now) => take(now, change))
    })
    source.addEventListener('error', () => {
      // The browser comes back by itself after a lost connection, and gives up after a refusal.
      if (source.readyState === EventSource.CLOSED) {
        setRefused(true)
      }
    })
    return () => source.close()
  }, [botId, canShow, chatId, isRefused, isWatching, machineId])

  useEffect(() => {
    if (!isRefused) {
      return
    }
    const retry = window.setTimeout(() => setRefused(false), RETRY_MS)
    return () => window.clearTimeout(retry)
  }, [isRefused])

  const setAside = useCallback((fromId: string) => {
    setHeld((now) => ({ ...now, wentBackTo: fromId }))
  }, [])
  const { status, state, items, aside } = held
  return { status, state, items, aside, setAside }
}
