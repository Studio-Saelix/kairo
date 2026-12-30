import type {
  ConsoleChatItem,
  ConsoleChatState,
  ConsoleChatWorker
} from '@orca-cloud/connector-contract'
import type { ReactNode } from 'react'
import { doingNow, doingStep, shapeOf, type Step } from './chat-story.js'
import type { OpenChat } from './console-chats.js'
import { useConsole, type WorkEntry } from './console-data.js'
import { Glyph, Icon, State, type Tone } from './console-icons.js'
import { count, formatSpan } from './console-text.js'
import { Monogram, Orb } from './pictures.js'
import { botsOf, openWorkOf, toolOf, type BotView } from './work-data.js'
import { Helpers } from './work-parts.js'
import { leadState, sinceChange } from './work-story.js'

const FULL_PERCENT = 85

const shortCount = (amount: number): string =>
  amount >= 1_000_000
    ? `${(amount / 1_000_000).toFixed(1)} M`
    : amount >= 1000
      ? `${Math.round(amount / 1000)} K`
      : String(amount)

/** How much of what the bot can keep in mind this chat fills. */
function ContextUse({
  context: { percent, window }
}: {
  context: NonNullable<ConsoleChatState['context']>
}): ReactNode {
  const shown = Math.min(100, Math.round(percent))
  return (
    <span className="context-use">
      <span className={percent > FULL_PERCENT ? 'meter high' : 'meter'}>
        <i style={{ width: `${shown}%` }} />
      </span>
      <small>
        {shown}% of {window === undefined ? 'its' : shortCount(window)} context
      </small>
    </span>
  )
}

const WORKER_STATES: Readonly<Record<ConsoleChatWorker['state'], { tone: Tone; word: string }>> = {
  working: { tone: 'working', word: 'Working' },
  done: { tone: 'done', word: 'Done' },
  failed: { tone: 'bad', word: 'Failed' },
  stopped: { tone: 'quiet', word: 'Stopped' },
  quiet: { tone: 'quiet', word: 'Nothing right now' }
}

function Workers({
  workers,
  items,
  isHeard
}: {
  workers: readonly ConsoleChatWorker[]
  items: readonly ConsoleChatItem[]
  isHeard: boolean
}): ReactNode {
  return (
    <ul className="helpers">
      {workers.map(({ id, name, state, doing, tokens }) => {
        const { tone, word } = WORKER_STATES[state]
        const last = items.findLast(
          (item): item is Step => item.kind === 'step' && item.worker === id
        )
        const step = state === 'working' ? (doing ?? last?.step) : undefined
        const file = step !== undefined && last?.step === step ? last.name : undefined
        return (
          <li key={id}>
            <Glyph tone={isHeard || state !== 'working' ? tone : 'away'} />
            <span>
              <strong>{name}</strong>
              <small>
                {step === undefined ? word : doingStep(step, file !== undefined)}
                {file !== undefined && (
                  <>
                    {' '}
                    <span className="chip">{file}</span>
                  </>
                )}
              </small>
            </span>
            <small>{tokens === undefined ? '' : shortCount(tokens)}</small>
          </li>
        )
      })}
    </ul>
  )
}

function CrewBot({ view, label }: { view: BotView; label: string }): ReactNode {
  const { openChat } = useConsole()
  return (
    <button type="button" className="crew-bot" onClick={() => openChat(view)}>
      <Monogram name={view.name} tone={view.tone} />
      <span>
        <small>{label}</small>
        <strong>{view.name}</strong>
      </span>
      <Icon name="chevron" size={14} />
    </button>
  )
}

function CrewEnd({
  label,
  name,
  children
}: {
  label: string
  name: string
  children: ReactNode
}): ReactNode {
  return (
    <p className="crew-bot">
      {children}
      <span>
        <small>{label}</small>
        <strong>{name}</strong>
      </span>
    </p>
  )
}

/** Who gave it the work, who helps with it, and what comes after. */
export function ChatCrew({
  view,
  now,
  chat,
  isHeard
}: {
  view: BotView
  now: WorkEntry | undefined
  chat: OpenChat
  isHeard: boolean
}): ReactNode {
  const { data } = useConsole()
  const { machineId, id, name, tone, word } = view
  const giver = botsOf(data).find(
    (bot) => bot.machineId === machineId && bot.name === now?.handedBy
  )
  const { workers = [], context = null } = chat.state ?? {}
  const planned = now?.steps ?? []
  const waiting = openWorkOf(data, machineId, id).filter((entry) => entry !== now)
  return (
    <div className="messages crew">
      <div className="crew-line">
        {giver !== undefined ? (
          <CrewBot view={giver} label="Got it from" />
        ) : (
          <CrewEnd label="Got it from" name={now?.handedBy ?? 'You'}>
            {now?.handedBy === undefined ? <Glyph tone="good" /> : <Monogram name={now.handedBy} />}
          </CrewEnd>
        )}
        {now?.issue !== undefined && (
          <p className="chips crew-got">
            <span className="chip" title={now.issue.title}>
              1 {toolOf(now.issue)} issue
            </span>
          </p>
        )}
        <div className="crew-now">
          <header>
            <Orb tone={tone} size={20} shape={shapeOf(chat.items)} />
            <strong>{name}</strong>
            <State tone={tone}>{word}</State>
          </header>
          <p>
            {(isHeard ? doingNow(chat) : null) ??
              now?.title ??
              chat.state?.title ??
              'Nothing right now'}
          </p>
          {context !== null && <ContextUse context={context} />}
        </div>
        {workers.length > 0 ? (
          <>
            <p className="crew-count">
              {count(workers.length, 'worker')},{' '}
              {workers.filter(({ state }) => state === 'working').length} working
            </p>
            <Workers workers={workers} items={chat.items} isHeard={isHeard} />
          </>
        ) : (
          planned.length > 0 && (
            <>
              <p className="crew-count">
                {count(planned.length, 'worker')},{' '}
                {planned.filter(({ state }) => state === 'working').length} working
              </p>
              <Helpers entry={now} />
            </>
          )
        )}
        <CrewEnd
          label="After this"
          name={now === undefined ? 'Nothing planned' : 'Not reported yet'}
        >
          <Glyph tone="todo" />
        </CrewEnd>
      </div>
      {waiting.length > 0 && (
        <section className="crew-queue">
          <h3>Next in line</h3>
          <ol>
            {waiting.map((entry) => (
              <li key={entry.id}>
                <span>
                  <strong>{entry.title}</strong>
                  <small>
                    {leadState(data, entry).word} {formatSpan(sinceChange(entry))}
                  </small>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}
