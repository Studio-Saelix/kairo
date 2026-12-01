import pg from 'pg'
import { errorFields, type Logger } from '../logger.js'

export const DELIVERY_CHANNEL = 'kairo_delivery'

export type DeliveryNotifier = Readonly<{
  wait(key: string, timeoutMs: number): Promise<void>
  close(): Promise<void>
}>

// One shared LISTEN connection: a poll waits on it instead of holding a pooled client or a transaction.
export function createDeliveryNotifier(
  connectionString: string,
  logger: Logger
): DeliveryNotifier {
  let client: pg.Client | null = null
  let connecting: Promise<void> | null = null
  const waiters = new Map<string, Set<() => void>>()

  const resolveKey = (key: string): void => {
    const set = waiters.get(key)
    if (!set) return
    waiters.delete(key)
    for (const resolve of set) resolve()
  }

  const resolveAll = (): void => {
    const all = [...waiters.values()]
    waiters.clear()
    for (const set of all) for (const resolve of set) resolve()
  }

  const connect = async (): Promise<void> => {
    if (client) return
    if (!connecting) {
      connecting = (async () => {
        const next = new pg.Client({
          connectionString,
          application_name: 'kairo-cloud-notify'
        })
        next.on('notification', (message) => {
          if (message.channel === DELIVERY_CHANNEL && message.payload) resolveKey(message.payload)
        })
        next.on('error', (error) => {
          logger.warn('delivery listener failed', errorFields(error))
          client = null
          resolveAll()
        })
        await next.connect()
        await next.query(`LISTEN ${DELIVERY_CHANNEL}`)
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

  return {
    async wait(key, timeoutMs) {
      await connect()
      await new Promise<void>((resolve) => {
        const set = waiters.get(key) ?? new Set<() => void>()
        waiters.set(key, set)
        let timer: NodeJS.Timeout
        const finish = (): void => {
          clearTimeout(timer)
          set.delete(finish)
          if (set.size === 0) waiters.delete(key)
          resolve()
        }
        set.add(finish)
        timer = setTimeout(finish, timeoutMs)
      })
    },
    async close() {
      resolveAll()
      const current = client
      client = null
      await current?.end()
    }
  }
}
