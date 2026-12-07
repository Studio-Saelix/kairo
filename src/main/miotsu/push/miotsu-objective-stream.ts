import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuPushHealthState } from '../../../shared/miotsu/miotsu-push-types'
import { MIOTSU_PUSH_DEFAULT_HEARTBEAT_MS } from '../../../shared/miotsu/miotsu-push-types'
import {
  clampMiotsuPushHeartbeatMs,
  miotsuPushHeartbeatTimeoutMs,
  nextMiotsuPushBackoffMs
} from '../../../shared/miotsu/miotsu-push-backoff'
import { MiotsuSseParser, parseMiotsuPushFrame } from '../../../shared/miotsu/miotsu-push-sse'
import type { MiotsuPushStreamDeps } from './miotsu-push-stream-types'
import { applyMiotsuPushFrame } from './miotsu-objective-ingress'
import { runMiotsuPushReset } from './miotsu-push-reset'
import { miotsuPushConnectionKey } from './miotsu-push-store'
import { unrefTimer } from './miotsu-push-timer'

/**
 * One long-lived SSE loop for one registered delivery. It reconnects with bounded backoff, resumes
 * from the persisted cursor, treats two missed heartbeats as an idle stream, and runs exactly one
 * reset list pass (retried once on an inconsistent list). `03-operations.md` section 14.
 */
export class MiotsuPushStreamClient {
  private stopped = false
  private controller: AbortController | null = null
  private sleepTimer: ReturnType<typeof setTimeout> | null = null
  private wake: (() => void) | null = null
  private attempt = 0
  private retriedWithoutCursor = false
  private cursor: string | null = null
  private lastEventAt: string | null = null
  private running: Promise<void> | null = null

  constructor(private readonly deps: MiotsuPushStreamDeps) {}

  async start(): Promise<void> {
    if (this.running !== null) {
      return this.running
    }
    this.emit('connecting', null)
    this.cursor = await this.deps.store.cursorFor(this.connectionKey())
    this.running = this.loop().finally(() => {
      this.running = null
      this.deps.onFinished?.()
    })
    return this.running
  }

  async finished(): Promise<void> {
    await this.running?.catch(() => undefined)
  }

  stop(): void {
    this.stopped = true
    this.controller?.abort()
    this.wake?.()
    if (this.sleepTimer !== null) {
      clearTimeout(this.sleepTimer)
      this.sleepTimer = null
    }
    this.emit('stopped', null)
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      this.emit(this.attempt === 0 ? 'connecting' : 'reconnecting', null)
      const controller = new AbortController()
      this.controller = controller
      const opened = await this.deps.open({ cursor: this.cursor, signal: controller.signal })
      if (this.stopped) {
        this.controller = null
        return
      }
      if (!opened.ok) {
        this.controller = null
        if (opened.retryWithoutCursor) {
          if (this.retriedWithoutCursor) {
            this.emit('offline', 'Miotsu rejected the saved cursor twice.')
            return
          }
          this.retriedWithoutCursor = true
          this.cursor = null
          continue
        }
        if (opened.final) {
          this.emit('offline', opened.error.message)
          return
        }
        await this.wait(this.retryDelay(opened.error))
        continue
      }
      this.retriedWithoutCursor = false
      const outcome = await this.consume(opened.response, controller)
      this.controller = null
      if (this.stopped || outcome === 'stopped') {
        return
      }
      await this.wait(this.backoff())
    }
  }

  private async consume(
    response: Response,
    controller: AbortController
  ): Promise<'normal' | 'error' | 'stopped'> {
    const body = response.body
    if (body === null) {
      this.emit('reconnecting', 'Miotsu opened an event stream without a body.')
      return 'error'
    }
    const reader = body.getReader()
    const decoder = new TextDecoder()
    const parser = new MiotsuSseParser()
    let heartbeatMs = MIOTSU_PUSH_DEFAULT_HEARTBEAT_MS
    let timedOut = false
    let watchdog: ReturnType<typeof setTimeout> | null = null
    const arm = (): void => {
      if (watchdog !== null) {
        clearTimeout(watchdog)
      }
      const timeout =
        this.deps.heartbeatTimeoutOverrideMs ?? miotsuPushHeartbeatTimeoutMs(heartbeatMs)
      watchdog = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, timeout)
      unrefTimer(watchdog)
    }
    arm()
    try {
      for (;;) {
        if (this.stopped) {
          await reader.cancel().catch(() => undefined)
          return 'stopped'
        }
        let chunk: ReadableStreamReadResult<Uint8Array>
        try {
          chunk = await reader.read()
        } catch {
          return this.stopped ? 'stopped' : timedOut ? 'error' : 'error'
        }
        if (chunk.done) {
          if (timedOut) {
            this.emit('reconnecting', 'The Miotsu event stream missed two heartbeats.')
            return 'error'
          }
          return 'normal'
        }
        arm()
        const messages = parser.push(decoder.decode(chunk.value, { stream: true }))
        if (parser.overflowed) {
          this.emit(
            'reconnecting',
            'Miotsu sent a frame larger than 64 KiB; the stream was dropped.'
          )
          await reader.cancel().catch(() => undefined)
          return 'error'
        }
        for (const message of messages) {
          const frame = parseMiotsuPushFrame(message.data)
          if (frame === null) {
            continue
          }
          // The SSE id must equal the payload cursor; a missing or mismatched id is not applied.
          if (message.id !== frame.cursor) {
            continue
          }
          if (
            (frame.type === 'ready' || frame.type === 'objective') &&
            frame.deliveryId !== this.deps.deliveryId
          ) {
            continue
          }
          if (frame.type === 'ready') {
            heartbeatMs = clampMiotsuPushHeartbeatMs(frame.heartbeatMs)
            this.lastEventAt = new Date(this.now()).toISOString()
            await this.persistCursor(frame.cursor)
            this.emit('connected', null)
            continue
          }
          if (frame.type === 'reset') {
            const reset = await this.handleReset(frame.retentionSeconds)
            if (!reset.ok) {
              this.emit(
                'reconnecting',
                'Miotsu reset could not be reconciled; Kairo kept the previous cursor.'
              )
              await reader.cancel().catch(() => undefined)
              return 'error'
            }
            await this.persistCursor(frame.cursor)
            this.lastEventAt = new Date(this.now()).toISOString()
            this.emit(
              'connected',
              reset.inconsistent
                ? 'Miotsu reset list omitted a non-terminal objective; Kairo kept its local state.'
                : null
            )
            continue
          }
          await applyMiotsuPushFrame(
            this.deps.store,
            this.deps.connection,
            frame,
            new Date(this.now()).toISOString()
          )
          await this.deps.onFrame?.(frame)
          await this.persistCursor(frame.cursor)
          this.attempt = 0
          this.lastEventAt = new Date(this.now()).toISOString()
          this.emit('connected', null)
          this.deps.onFrameApplied?.()
        }
      }
    } finally {
      if (watchdog !== null) {
        clearTimeout(watchdog)
      }
      await reader.cancel().catch(() => undefined)
    }
  }

  private handleReset(retentionSeconds: number): Promise<{ ok: boolean; inconsistent: boolean }> {
    return runMiotsuPushReset(
      {
        store: this.deps.store,
        connectionKey: this.connectionKey(),
        deliveryId: this.deps.deliveryId,
        listReset: this.deps.listReset,
        readReset: this.deps.readReset,
        now: () => this.now(),
        ...(this.deps.onResetObjective === undefined
          ? {}
          : {
              onObjective: async (objective) => {
                await this.deps.onResetObjective?.({
                  objectiveId: objective.objectiveId,
                  revision: objective.revision,
                  repository: objective.repository?.repositoryRef ?? null,
                  target: objective.target
                })
              }
            })
      },
      retentionSeconds
    )
  }

  private async persistCursor(cursor: string): Promise<void> {
    this.cursor = cursor
    await this.deps.store.setCursor(this.connectionKey(), cursor)
  }

  private backoff(): number {
    const delay = nextMiotsuPushBackoffMs(this.attempt, this.deps.random)
    this.attempt += 1
    return delay
  }

  private retryDelay(error: MiotsuCredentialError): number {
    if (error.retryAfterSeconds !== undefined) {
      return Math.max(1_000, error.retryAfterSeconds * 1_000)
    }
    return this.backoff()
  }

  private wait(ms: number): Promise<void> {
    if (this.stopped) {
      return Promise.resolve()
    }
    if (this.deps.sleep !== undefined) {
      return this.deps.sleep(ms)
    }
    return new Promise((resolve) => {
      this.wake = () => {
        this.wake = null
        if (this.sleepTimer !== null) {
          clearTimeout(this.sleepTimer)
          this.sleepTimer = null
        }
        resolve()
      }
      this.sleepTimer = setTimeout(() => {
        this.sleepTimer = null
        this.wake = null
        resolve()
      }, ms)
      unrefTimer(this.sleepTimer)
    })
  }

  private emit(state: MiotsuPushHealthState, message: string | null): void {
    this.deps.onHealth({
      state,
      message,
      cursor: this.cursor,
      lastEventAt: this.lastEventAt
    })
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private connectionKey(): string {
    return miotsuPushConnectionKey(this.deps.connection)
  }
}
