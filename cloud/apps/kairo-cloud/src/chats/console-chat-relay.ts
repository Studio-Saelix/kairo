import { randomUUID } from 'node:crypto'
import type {
  ConsoleChatAnswer,
  ConsoleChatItem,
  ConsoleChatState,
  ConsoleChatUpdate
} from '@orca-cloud/connector-contract'
import { CONSOLE_CHAT_LIMITS } from '@orca-cloud/connector-contract'

/** One chat, as a page asks for it. No `chatId` is the bot's home chat. */
export type AskedChat = Readonly<{
  accountId: string
  machineId: string
  botId: string
  chatId?: string | undefined
}>

export type ChatChange = Pick<ConsoleChatUpdate, 'state' | 'order' | 'items' | 'ended'> & {
  // Everything there is, so the page forgets what it had.
  whole?: true
}
type Reader = (change: ChatChange) => void

/** What a page has open. It asks the host again under the same id when the host has gone quiet. */
export type ChatWatch = {
  readonly id: string
  readonly asked: AskedChat
  heardAt: number
  askedAt: number
}

type Held = ChatWatch & {
  seq: number | null
  state: ConsoleChatState | null
  items: Map<string, ConsoleChatItem>
  readers: Set<Reader>
}

const keyOf = ({ accountId, machineId, botId, chatId }: AskedChat): string =>
  JSON.stringify([accountId, machineId, botId, chatId ?? null])

/**
 * The chats that pages have open now, in memory only: a host's words pass through here and are gone
 * with the last page that shows them (ADR-0012). One process serves a deployment, and a host starts
 * a chat over when a new one doesn't know it.
 */
export class ConsoleChatRelay {
  private readonly byKey = new Map<string, Held>()
  private readonly byId = new Map<string, Held>()

  constructor(readonly now: () => number = Date.now) {}

  /** Pages with the same chat open share what one host sends. `close` when a page leaves. */
  open(asked: AskedChat, reader: Reader): { watch: ChatWatch; close: () => void } {
    const key = keyOf(asked)
    const watch = this.byKey.get(key) ?? {
      id: randomUUID(),
      asked,
      heardAt: 0,
      askedAt: 0,
      seq: null,
      state: null,
      items: new Map(),
      readers: new Set<Reader>()
    }
    this.byKey.set(key, watch)
    this.byId.set(watch.id, watch)
    watch.readers.add(reader)
    if (watch.state !== null) {
      const items = [...watch.items.values()]
      reader({ whole: true, state: watch.state, order: items.map(({ id }) => id), items })
    }
    return {
      watch,
      close: () => {
        watch.readers.delete(reader)
        if (watch.readers.size === 0) {
          this.forget(watch)
        }
      }
    }
  }

  take(
    host: Pick<AskedChat, 'accountId' | 'machineId'>,
    update: ConsoleChatUpdate
  ): ConsoleChatAnswer {
    const watch = this.byId.get(update.watchId)
    if (watch?.asked.accountId !== host.accountId || watch.asked.machineId !== host.machineId) {
      return { watching: false }
    }
    if (update.ended !== undefined) {
      this.tell(watch, { items: [], ended: update.ended })
      this.forget(watch)
      return { watching: false }
    }
    watch.heardAt = this.now()
    const change = this.merge(watch, update)
    if (change === null) {
      watch.seq = null
      return { watching: true, whole: true }
    }
    watch.seq = update.seq
    if (change.state !== undefined || change.order !== undefined || change.items.length > 0) {
      this.tell(watch, change)
    }
    return { watching: true }
  }

  /** Null where the update doesn't follow what is here. */
  private merge(watch: Held, { seq, state, order, items }: ConsoleChatUpdate): ChatChange | null {
    const isWhole = seq === 0
    if (isWhole ? state === undefined || order === undefined : seq !== (watch.seq ?? -2) + 1) {
      return null
    }
    const known = isWhole ? new Map<string, ConsoleChatItem>() : new Map(watch.items)
    for (const item of items) {
      known.set(item.id, item)
    }
    const kept = (order ?? [...watch.items.keys()]).flatMap((id) => known.get(id) ?? [])
    if (kept.length !== (order?.length ?? known.size) || kept.length > CONSOLE_CHAT_LIMITS.items) {
      return null
    }
    watch.items = new Map(kept.map((item) => [item.id, item]))
    watch.state = state ?? watch.state
    return {
      ...(isWhole ? { whole: true as const } : {}),
      ...(state === undefined ? {} : { state }),
      ...(order === undefined ? {} : { order }),
      items
    }
  }

  private tell(watch: Held, change: ChatChange): void {
    for (const reader of watch.readers) {
      reader(change)
    }
  }

  private forget(watch: Held): void {
    this.byId.delete(watch.id)
    if (this.byKey.get(keyOf(watch.asked)) === watch) {
      this.byKey.delete(keyOf(watch.asked))
    }
  }
}
