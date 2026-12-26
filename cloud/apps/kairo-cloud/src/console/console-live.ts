import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { DeliveryNotifier } from '../connector/connector-notifier.js'
import type { Database } from '../db/pool.js'
import { isConsoleSessionLive } from './console-store.js'

// Under the idle limit of common proxies, and how soon a signed-out page stops hearing changes.
const PING_MS = 25_000
const MAX_STREAMS_PER_ACCOUNT = 20

/** Says that something changed, never what: the page reads it again through the same checks. */
export function consoleLiveStream({
  db,
  notifier,
  shutdown,
  pingMs = PING_MS
}: {
  db: Database
  notifier?: DeliveryNotifier | undefined
  shutdown?: AbortSignal | undefined
  pingMs?: number
}): (c: Context, session: { id: string; accountId: string }) => Response {
  const open = new Map<string, number>()
  return (c, { id, accountId }) => {
    const streams = open.get(accountId) ?? 0
    // The page keeps its own refresh, and asks again with it.
    if (notifier === undefined || shutdown?.aborted || streams >= MAX_STREAMS_PER_ACCOUNT) {
      return c.body(null, 503)
    }
    open.set(accountId, streams + 1)
    // Caddy and nginx both pass this through at once instead of buffering it.
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      let wake = (): void => {}
      let changed = true
      const stop = (): void => {
        stream.abort()
        wake()
      }
      const forget = notifier.onConsoleChange(accountId, () => {
        changed = true
        wake()
      })
      stream.onAbort(() => wake())
      shutdown?.addEventListener('abort', stop, { once: true })
      try {
        while (!stream.aborted && !stream.closed) {
          if (changed) {
            changed = false
            await stream.writeSSE({ event: 'work', data: '' })
          } else {
            if (!(await isConsoleSessionLive(db, id))) {
              return
            }
            await stream.write(': still here\n\n')
          }
          if (changed || stream.aborted) {
            continue
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, pingMs)
            wake = () => {
              clearTimeout(timer)
              resolve()
            }
          })
        }
      } finally {
        forget()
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
