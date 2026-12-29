import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Problem, useAction } from './action-parts.js'
import { whyNoActions } from './console-actions.js'
import type { OpenChat } from './console-chats.js'
import { hostState, machineLabel, useConsole } from './console-data.js'
import { Icon } from './console-icons.js'
import { formatClock } from './console-text.js'
import { useView } from './console-view.js'
import type { BotView } from './work-data.js'

const MOST_LINES_PX = 132
type When = 'next' | 'now'
const WHENS: readonly { key: When; label: string }[] = [
  { key: 'next', label: 'Next step' },
  { key: 'now', label: 'Now' }
]

/** What was written while the bot was busy. It reads these at its next step, or now when told to. */
export function ChatQueue({ view, chat }: { view: BotView; chat: OpenChat }): ReactNode {
  const { act, isBusy, problem } = useAction(view.machineId)
  const { chatId = null, queued = [] } = chat.state ?? {}
  if (chatId === null || queued.length === 0) {
    return null
  }
  return (
    <>
      <ul className="chat-queue" aria-label="Waiting for the next step">
        {queued.map(({ id, text }) => {
          const change = { do: 'chat.queued', botId: view.id, chatId, messageId: id } as const
          return (
            <li key={id}>
              <Icon name="automations" size={14} />
              <span title={text}>{text}</span>
              <button
                type="button"
                className="link"
                disabled={isBusy}
                onClick={() => void act({ ...change, now: true })}
              >
                Send now
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove “${text}”`}
                disabled={isBusy}
                onClick={() => void act({ ...change, now: false })}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          )
        })}
      </ul>
      <Problem>{problem}</Problem>
    </>
  )
}

export function Composer({
  view,
  chat,
  olderId,
  onSent
}: {
  view: BotView
  chat: OpenChat
  /** One of its other chats, or null for the one with its owner. */
  olderId: string | null
  onSent: () => void
}): ReactNode {
  const { data } = useConsole()
  const { noteMessage } = useView()
  const { machineId, id, name } = view
  const { act, isBusy, problem } = useAction(machineId)
  const [text, setText] = useState('')
  const [when, setWhen] = useState<When>('next')
  const field = useRef<HTMLTextAreaElement>(null)
  const why = whyNoActions(data, machineId)
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  const isAway = host === undefined || hostState(host) !== 'online'
  const { chatId = null, turn = null } = chat.state ?? {}
  const isRunning = chat.status === 'live' && turn !== null

  useLayoutEffect(() => {
    if (field.current) {
      field.current.style.height = ''
      field.current.style.height = `${Math.min(field.current.scrollHeight, MOST_LINES_PX)}px`
    }
  }, [text])

  const send = async (how: When = when): Promise<void> => {
    const words = text.trim()
    if (isBusy || words === '') {
      return
    }
    const result = await act({
      do: 'bot.message',
      botId: id,
      text: words,
      ...(olderId === null ? {} : { chatId: olderId }),
      ...(isRunning && how === 'now' ? { now: true as const } : {})
    })
    if (result.ok) {
      const place =
        result.action.state === 'waiting'
          ? `Held until ${machineLabel(data, machineId)} is back`
          : 'Sent'
      noteMessage({ machineId, id }, words, `${place}, ${formatClock(Date.now())}`)
      setText('')
      onSent()
      field.current?.focus()
    }
  }
  return (
    <form
      className="composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        void send()
      }}
      aria-busy={isBusy}
    >
      <Problem>{problem}</Problem>
      <div className="composer-box">
        <textarea
          ref={field}
          rows={1}
          aria-label={`Message ${name}`}
          placeholder={`${view.tone === 'working' || isRunning ? 'Guide' : 'Message'} ${name}`}
          maxLength={8000}
          disabled={why !== null}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            const isPhone = window.matchMedia('(pointer: coarse)').matches
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !isPhone
            ) {
              event.preventDefault()
              void send(event.metaKey || event.ctrlKey ? 'now' : when)
            }
          }}
        />
        <div className="composer-bar">
          {isRunning && why === null ? (
            <span className="read-when" role="radiogroup" aria-label="When it reads this">
              {WHENS.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={when === key}
                  onClick={() => setWhen(key)}
                >
                  {label}
                </button>
              ))}
            </span>
          ) : (
            <small>
              {why ??
                (isAway ? 'Waits up to 24 hours' : `Goes to ${machineLabel(data, machineId)}`)}
            </small>
          )}
          {isRunning && chatId !== null && why === null && (
            <button
              type="button"
              className="round-button stacked"
              aria-label="Stop this turn"
              title="Stop this turn"
              disabled={isBusy}
              onClick={() => void act({ do: 'chat.stop', botId: id, chatId, turnId: turn.id })}
            >
              <Icon name="stop" size={16} />
            </button>
          )}
          <button
            type="submit"
            className="round-button"
            aria-label={isAway ? 'Send when back' : 'Send'}
            title={isAway ? 'Send when back' : 'Send'}
            disabled={isBusy || text.trim() === ''}
          >
            <Icon name="send" size={16} />
          </button>
        </div>
      </div>
    </form>
  )
}
