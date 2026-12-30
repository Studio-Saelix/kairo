import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { errorFields, type Logger } from '../logger.js'
import { CONSOLE_CHANNEL } from '../work/work-store.js'

export const DELIVERY_CHANNEL = 'kairo_delivery'
const CONSOLE_RECONNECT_MS = 5_000

export type DeliveryNotifier = Readonly<{
  wait(key: string, timeoutMs: number): Promise<void>
  // Told of each change to an account's work, and when changes may have been missed.
  onConsoleChange(accountId: string, listener: () => void): () => void
  close(): Promise<void>
}>

// One shared LISTEN connection: a poll waits on it instead of holding a pooled client or a transaction.
export function createDeliveryNotifier(connectionString: string, logger: Logger): DeliveryNotifier {
  let client: pg.Client | null = null
  let connecting: Promise<void> | null = null
  let closed = false
  const waiters = new Map<string, Set<() => void>>()
  const consoleListeners = new Map<string, Set<() => void>>()

  const tellConsoles = (accountId?: string): void => {
    const told =
      accountId === undefined ? [...consoleListeners.values()] : [consoleListeners.get(accountId)]
    for (const set of told) {
      for (const listener of set ?? []) {
        listener()
      }
    }
  }

  const resolveKey = (key: string): void => {
    const set = waiters.get(key)
    if (!set) {
      return
    }
    waiters.delete(key)
    for (const resolve of set) {
      resolve()
    }
  }

  const resolveAll = (): void => {
    const all = [...waiters.values()]
    waiters.clear()
    for (const set of all) {
      for (const resolve of set) {
        resolve()
      }
    }
  }

  const connect = async (): Promise<void> => {
    if (closed || client) {
      return
    }
    if (!connecting) {
      connecting = (async () => {
        const next = new pg.Client({
          connectionString,
          application_name: 'kairo-cloud-notify'
        })
        next.on('notification', (message) => {
          if (message.channel === DELIVERY_CHANNEL && message.payload) {
            resolveKey(message.payload)
          }
          if (message.channel === CONSOLE_CHANNEL && message.payload) {
            tellConsoles(message.payload)
          }
        })
        next.on('error', (error) => {
          logger.warn('delivery listener failed', errorFields(error))
          if (client === next) {
            client = null
          }
          resolveAll()
          void reconnectForConsoles()
          // Drop the broken socket instead of leaking it for the life of the process.
          void next.end().catch(() => undefined)
        })
        await next.connect()
        if (closed) {
          await next.end().catch(() => undefined)
          return
        }
        await next.query(`LISTEN ${DELIVERY_CHANNEL}`)
        await next.query(`LISTEN ${CONSOLE_CHANNEL}`)
        client = next
      })().finally(() => {
        connecting = null
      })
    }
    try {
      await connecting
    } catch (error) {
      logger.warn('delivery listener could not connect', errorFields(error))
    }
  }

  // A poll reconnects by waiting again; an open console page has no such next call.
  const reconnectForConsoles = async (): Promise<void> => {
    while (!closed && client === null && consoleListeners.size > 0) {
      await connect()
      if (client !== null) {
        tellConsoles()
        return
      }
      await delay(CONSOLE_RECONNECT_MS, undefined, { ref: false })
    }
  }

  return {
    onConsoleChange(accountId, listener) {
      const set = consoleListeners.get(accountId) ?? new Set<() => void>()
      consoleListeners.set(accountId, set.add(listener))
      void reconnectForConsoles()
      return () => {
        set.delete(listener)
        if (set.size === 0 && consoleListeners.get(accountId) === set) {
          consoleListeners.delete(accountId)
        }
      }
    },
    async wait(key, timeoutMs) {
      if (closed) {
        return
      }
      await connect()
      if (closed) {
        return
      }
      await new Promise<void>((resolve) => {
        const set = waiters.get(key) ?? new Set<() => void>()
        waiters.set(key, set)
        let timer: NodeJS.Timeout
        const finish = (): void => {
          clearTimeout(timer)
          set.delete(finish)
          if (set.size === 0) {
            waiters.delete(key)
          }
          resolve()
        }
        set.add(finish)
        timer = setTimeout(finish, timeoutMs)
      })
    },
    async close() {
      closed = true
      resolveAll()
      const current = client
      client = null
      await current?.end()
    }
  }
}
