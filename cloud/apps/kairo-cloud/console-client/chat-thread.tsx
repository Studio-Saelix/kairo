import type { ConsoleChatItem } from '@orca-cloud/connector-contract'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { chatNames, type NameFinder } from './chat-names.js'
import { ChatWords, NamedText } from './chat-words.js'
import {
  chatBlocks,
  didWords,
  doingWords,
  formatTook,
  stepRuns,
  shapeOf,
  tookOf,
  turnRuns,
  type ChatBlock,
  type Step
} from './chat-story.js'
import type { OpenChat } from './console-chats.js'
import { useConsole } from './console-data.js'
import { Glyph, Icon } from './console-icons.js'
import type { Target } from './console-routes.js'
import { count, formatClock } from './console-text.js'
import { Orb } from './pictures.js'

const MOST_PHASES = 4
const MOST_CHIPS = 3
// Someone who scrolled up to read stays where they are.
const NEAR_END_PX = 90

export function useNow(isTicking: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isTicking) {
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isTicking])
  return now
}

export function Chips({ names }: { names: readonly string[] }): ReactNode {
  const shown = names.slice(-MOST_CHIPS)
  return names.length === 0 ? null : (
    <span className="chips">
      {shown.map((name) => (
        <span key={name} className="chip">
          {name}
        </span>
      ))}
      {names.length > shown.length && (
        <span className="chip">{names.length - shown.length} more</span>
      )}
    </span>
  )
}

/** The steps between two things it said, folded into one quiet line. */
function StepGroup({ steps, isHeard }: { steps: readonly Step[]; isHeard: boolean }): ReactNode {
  const [isOpen, setOpen] = useState(false)
  const isRunning = isHeard && steps.some(({ state }) => state === 'running')
  const now = useNow(isRunning)
  const failed = steps.filter(({ state }) => state === 'failed').length
  const took = tookOf(steps, now)
  return (
    <div className="tool-group">
      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <span className="tool-stack" aria-hidden="true">
          {steps.slice(-3).map(({ id }) => (
            <i key={id}>
              <Icon name="tool" size={14} />
            </i>
          ))}
        </span>
        <strong className={isRunning ? 'shimmer' : ''}>
          {isRunning ? 'Using tools…' : `Used ${count(steps.length, 'tool')}`}
        </strong>
        {failed > 0 && !isRunning && <small>· {failed} failed</small>}
        {took !== null && <small>· {formatTook(took)}</small>}
        <Icon name="chevron" size={12} />
      </button>
      {isOpen && (
        <ol>
          {stepRuns(steps).map((run) => {
            const spent = tookOf(run.steps, now)
            return (
              <li key={run.id}>
                <Glyph
                  tone={
                    run.isRunning ? (isHeard ? 'working' : 'away') : run.hasFailed ? 'bad' : 'done'
                  }
                  size={12}
                />
                <span>
                  {didWords(run)} {run.names.length > 1 ? null : <Chips names={run.names} />}
                  {run.names.length > 1 && <Chips names={run.names} />}
                </span>
                <small>{run.hasFailed ? 'Failed' : spent === null ? '' : formatTook(spent)}</small>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

/** What it does now: each step comes in below the last one and stays. */
function Working({
  items,
  startedAt
}: {
  items: readonly ConsoleChatItem[]
  startedAt: number
}): ReactNode {
  const [isOpen, setOpen] = useState(true)
  const now = useNow(true)
  const runs = turnRuns(items).slice(-MOST_PHASES)
  const minutes = Math.floor((now - startedAt) / 60_000)
  return (
    <section className="working-now" aria-label="Working">
      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Orb tone="working" size={20} shape={shapeOf(items)} />
        <span className="shimmer">Working</span>
        <small aria-hidden="true">
          {minutes > 0
            ? `${minutes} min`
            : `${Math.max(0, Math.floor((now - startedAt) / 1000))} s`}
        </small>
        <Icon name="chevron" size={14} />
      </button>
      {isOpen && runs.length > 0 && (
        <ol aria-live="polite">
          {runs.map((run, index) => (
            <li key={run.id} className={index === runs.length - 1 ? 'on' : ''}>
              <span>{doingWords(run)}</span>
              <Chips names={run.names} />
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function CopyWords({ text }: { text: string }): ReactNode {
  const [isCopied, setCopied] = useState(false)
  useEffect(() => {
    if (!isCopied) {
      return
    }
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => window.clearTimeout(timer)
  }, [isCopied])
  return (
    <div className="message-actions">
      <button
        type="button"
        className={isCopied ? '' : 'solid'}
        aria-label={isCopied ? 'Copied' : 'Copy message'}
        title={isCopied ? 'Copied' : 'Copy'}
        onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
      >
        <Icon name={isCopied ? 'check' : 'copy'} size={15} />
      </button>
    </div>
  )
}

const NOTE_WORDS = {
  asks: 'It asked you something in Kairo.',
  problem: 'It ran into a problem here. Kairo has the details.',
  stopped: 'Stopped here.',
  cleared: 'It started over from here.',
  shortened: 'It shortened what it keeps in mind of this chat.'
} as const

function Block({
  block,
  name,
  names,
  isHeard
}: {
  block: ChatBlock
  name: string
  names: NameFinder
  isHeard: boolean
}): ReactNode {
  if (block.kind === 'steps') {
    return <StepGroup steps={block.steps} isHeard={isHeard} />
  }
  const { item } = block
  if (item.kind === 'note') {
    return (
      <p className="chat-note">
        {item.note === 'asks' && item.text !== undefined
          ? `It ${item.open ? 'asks' : 'asked'}: ${item.text}`
          : NOTE_WORDS[item.note]}
      </p>
    )
  }
  const rest = item.cut && <p className="chat-note">The rest of this is in Kairo.</p>
  if (item.by === 'bot') {
    return (
      <div className="message">
        <ChatWords text={item.text} names={item.live ? null : names} />
        {rest}
        {!item.live && <CopyWords text={item.text} />}
      </div>
    )
  }
  return (
    <div className={item.by === 'you' ? 'message mine' : 'message mine theirs'}>
      {item.by === 'other' && <span className="message-by">{item.name ?? 'Someone else'}</span>}
      <span className="message-text">
        <NamedText text={item.text} names={names} />
      </span>
      {rest}
      <small>
        Read by {name}, {formatClock(item.at)}
      </small>
    </div>
  )
}

/** What was said, and in between how much was done. */
export function ChatThread({
  chat,
  bot: { machineId, id },
  name,
  isHeard,
  note,
  after
}: {
  chat: OpenChat
  bot: Target
  name: string
  isHeard: boolean
  note: ReactNode
  after: ReactNode
}): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const isAtEnd = useRef(true)
  const { data } = useConsole()
  const names = useMemo(() => chatNames(data, { machineId, id }), [data, machineId, id])
  const { items, state } = chat
  useEffect(() => {
    // Moving the words under an open card would close it.
    if (box.current && isAtEnd.current && document.querySelector('.preview') === null) {
      box.current.scrollTop = box.current.scrollHeight
    }
  })
  return (
    <div
      ref={box}
      className="messages"
      onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
        isAtEnd.current = scrollHeight - scrollTop - clientHeight < NEAR_END_PX
      }}
    >
      {state?.hasOlder && <p className="chat-note">Older messages are in Kairo.</p>}
      {note}
      {chatBlocks(items).map((block) => (
        <Block
          key={block.kind === 'steps' ? block.id : block.item.id}
          block={block}
          name={name}
          names={names}
          isHeard={isHeard}
        />
      ))}
      {after}
      {isHeard && state?.turn && <Working items={items} startedAt={state.turn.startedAt} />}
    </div>
  )
}
