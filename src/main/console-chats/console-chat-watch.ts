// Follows one chat for the console page that has it open: everything once, then only what changed. The
// cloud answers each message with whether anyone still looks, and nothing is sent once nobody does.
import {
  CONNECTOR_CHAT_PATH,
  CONSOLE_CHAT_BEAT_MS,
  ConsoleChatAnswerSchema,
  type ConsoleChatUpdate
} from '../../../cloud/packages/connector-contract/src/console-chat-messages'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentSessionSubscribeEvent } from '../../shared/agent-session/agent-session-wire'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { SIGNED_OUT as ACCOUNT_CHANGED } from '../connector-cloud/connector-cloud-request'
import { consoleChatView, type ConsoleChatFacts, type ConsoleChatView } from './console-chat-view'

// Text arrives many times a second; a page reads it well at this pace.
const PACE_MS = 600
const RETRY_MS = 3_000
// A cloud that restarts or a network that drops comes back within this, or the page asks again.
const GIVE_UP_MS = 60_000

export type FollowedChat = {
  /** The session running the chat now; null before the bot has one. */
  sessionId: string | null
  facts: ConsoleChatFacts
}

export type ConsoleChatWatchDeps = {
  watchId: string
  account: string
  cloud: () => Pick<ConnectorCloud, 'call' | 'signedInAccount'> | null
  allowed: () => boolean
  /** Null once the bot or the chat is gone. */
  chat: () => Promise<FollowedChat | null>
  follow: (
    sessionId: string,
    emit: (event: AgentSessionSubscribeEvent) => void,
    end: () => void
  ) => Promise<() => void>
  onStopped: () => void
}

type Sent = { state: string; order: string; items: Map<string, string> }

export class ConsoleChatWatch {
  private state: StructuredAgentSessionState = EMPTY_STRUCTURED_AGENT_SESSION
  private chat: FollowedChat | null = null
  private following: { sessionId: string; stop: () => void } | null = null
  private sent: Sent | null = null
  private seq = 0
  private changed = true
  private failed = false
  private wake = (): void => {}
  private stopped = false
  private answeredAt = Date.now()

  constructor(private readonly deps: ConsoleChatWatchDeps) {}

  stop(): void {
    this.stopped = true
    this.wake()
  }

  async run(): Promise<void> {
    try {
      let readAt = 0
      while (!this.stopped) {
        // A /clear moves the chat on to another session, and the list of chats grows.
        if (Date.now() - readAt >= CONSOLE_CHAT_BEAT_MS || this.following === null) {
          readAt = Date.now()
          if (!(await this.read())) {
            await this.send({ ended: 'gone' })
            return
          }
        }
        if (!this.deps.allowed()) {
          await this.send({ ended: 'switched_off' })
          return
        }
        this.changed = false
        if (!(await this.sendChanges())) {
          return
        }
        await this.pause(this.failed ? RETRY_MS : PACE_MS, false)
        if (!this.changed) {
          await this.pause(CONSOLE_CHAT_BEAT_MS, true)
        }
      }
    } finally {
      this.stopped = true
      this.following?.stop()
      this.deps.onStopped()
    }
  }

  private pause(ms: number, untilChanged: boolean): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
      this.wake = () => {
        if (this.stopped || untilChanged) {
          clearTimeout(timer)
          resolve()
        }
      }
    })
  }

  private async read(): Promise<boolean> {
    this.chat = await this.deps.chat()
    const sessionId = this.chat?.sessionId ?? null
    if (this.following?.sessionId !== sessionId) {
      this.following?.stop()
      this.following = null
      this.state = EMPTY_STRUCTURED_AGENT_SESSION
      if (sessionId !== null) {
        await this.follow(sessionId)
      }
    }
    return this.chat !== null
  }

  private async follow(sessionId: string): Promise<void> {
    const mine = { sessionId, stop: (): void => {} }
    let opens = true
    this.following = mine
    const stop = await this.deps.follow(
      sessionId,
      (event) => {
        if (this.following !== mine) {
          return
        }
        this.state = reduceStructuredAgentSession(this.state, {
          type: 'event',
          event,
          opensSubscription: opens
        })
        opens = false
        this.changed = true
        this.wake()
      },
      () => {
        // Kairo dropped this reader; the next pass follows the chat again from its start.
        if (this.following === mine) {
          this.following = null
          this.wake()
        }
      }
    )
    mine.stop = stop
    if (this.stopped || this.following !== mine) {
      stop()
    }
  }

  private async sendChanges(): Promise<boolean> {
    if (this.chat === null) {
      return false
    }
    const next = consoleChatView(this.state, this.chat.facts)
    // The page keeps what it has until the chat's first records arrive.
    if (this.chat.sessionId !== null && this.state.status !== 'ready') {
      return this.send(this.sent === null ? null : {})
    }
    return this.send(this.changesSince(next), next)
  }

  private changesSince(
    next: ConsoleChatView
  ): Pick<ConsoleChatUpdate, 'state' | 'order' | 'items'> {
    const { sent } = this
    const state = JSON.stringify(next.state)
    const order = next.items.map(({ id }) => id)
    return {
      ...(sent?.state === state ? {} : { state: next.state }),
      ...(sent?.order === JSON.stringify(order) ? {} : { order }),
      items: next.items.filter((item) => sent?.items.get(item.id) !== JSON.stringify(item))
    }
  }

  /** False once the watch is over. */
  private async send(
    said: Partial<Pick<ConsoleChatUpdate, 'state' | 'order' | 'items' | 'ended'>> | null,
    view?: ConsoleChatView
  ): Promise<boolean> {
    if (said === null) {
      return true
    }
    const { account, watchId } = this.deps
    const cloud = this.deps.cloud()
    if (cloud?.signedInAccount() !== account) {
      return false
    }
    const update: ConsoleChatUpdate = {
      v: 1,
      watchId,
      seq: this.sent === null ? 0 : this.seq + 1,
      items: [],
      ...said
    }
    const answer = await cloud.call(CONNECTOR_CHAT_PATH, update, ConsoleChatAnswerSchema, {
      method: 'POST',
      background: true,
      beforeSend: () => (cloud.signedInAccount() === account ? undefined : ACCOUNT_CHANGED)
    })
    this.failed = !answer.ok
    if (!answer.ok) {
      // It may or may not have arrived, so only everything again is safe.
      this.sent = null
      this.changed = true
      return answer.status !== 404 && Date.now() - this.answeredAt < GIVE_UP_MS
    }
    this.answeredAt = Date.now()
    if (answer.value.whole) {
      this.sent = null
      this.changed = true
    } else {
      this.seq = update.seq
      this.sent = view ? held(view) : this.sent
    }
    return answer.value.watching
  }
}

const held = ({ state, items }: ConsoleChatView): Sent => ({
  state: JSON.stringify(state),
  order: JSON.stringify(items.map(({ id }) => id)),
  items: new Map(items.map((item) => [item.id, JSON.stringify(item)]))
})
