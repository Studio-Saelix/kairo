import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Problem, SentLately, useAction } from './action-parts.js'
import { whyNoActions } from './console-actions.js'
import { hostState, machineLabel, useConsole, type WorkEntry } from './console-data.js'
import { Glyph, Icon, State, type Tone } from './console-icons.js'
import { targetPath, type Target } from './console-routes.js'
import { agentName, count, formatClock, formatSpan } from './console-text.js'
import { targetKey, useView } from './console-view.js'
import { Monogram, Orb } from './pictures.js'
import {
  AnswerTrack,
  ConfirmAnswer,
  HeldNote,
  choicesOf,
  questionKey,
  questionTitle,
  sentAnswer,
  useAnswering
} from './question-answers.js'
import { botsOf, hostWord, openWorkOf, type BotView } from './work-data.js'
import { Helpers } from './work-parts.js'
import { leadState, sinceChange, topOf } from './work-story.js'

const MOST_LINES_PX = 132

type View = 'chat' | 'activity' | 'crew'
const VIEWS: readonly { key: View; label: string }[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'activity', label: 'Activity' },
  { key: 'crew', label: 'Crew' }
]

function BotHead({ view }: { view: BotView }): ReactNode {
  const { data, openChat } = useConsole()
  const { machineId, id, tone, word, bot } = view
  const { isFresh, reportedAt } = hostWord(data, machineId)
  const now = openWorkOf(data, machineId, id)[0]
  return (
    <div className="chat-who">
      <Orb tone={tone} size={52} />
      <span>
        <select
          aria-label="Chat with"
          value={targetKey(view)}
          onChange={(event) => {
            const next = botsOf(data).find((other) => targetKey(other) === event.target.value)
            if (next !== undefined) {
              openChat(next)
            }
          }}
        >
          {botsOf(data).map((other) => (
            <option key={targetKey(other)} value={targetKey(other)}>
              {other.name}
            </option>
          ))}
        </select>
        <span className="doing">{now?.title ?? word}</span>
        <small>
          {bot === undefined ? 'An agent' : agentName(bot.agent)} on {machineLabel(data, machineId)}
          {!isFresh && reportedAt !== null && `, last heard ${formatClock(Date.parse(reportedAt))}`}
        </small>
      </span>
    </div>
  )
}

/** Its question, above the message box: numbered, so each answer is one press. */
function AskCard({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, go } = useConsole()
  const { answers } = useView()
  const answering = useAnswering(entry)
  const words = answers[questionKey(entry)]
  const { question } = entry
  const choices = choicesOf(entry)
  if (words !== undefined || sentAnswer(data, entry) !== undefined) {
    return <AnswerTrack entry={entry} words={words} />
  }
  return (
    <section className="ask-card" aria-label={entry.title}>
      <header>
        <span className="needs-you">Needs you</span>
        <small>{formatSpan(sinceChange(entry))} ago</small>
        <button
          type="button"
          className="link"
          onClick={() => go(targetPath('/admin/inbox', { machineId: entry.machineId, id: entry.id }))}
        >
          Details
        </button>
      </header>
      <strong className="ask-title">{questionTitle(entry)}</strong>
      {answering.picked !== null ? (
        <ConfirmAnswer answering={answering} />
      ) : (
        answering.why === null && (
          <>
            <HeldNote entry={entry} />
            {choices.map((choice, index) => (
              <button
                key={choice.index}
                type="button"
                className={choice.isFirst ? 'answer-option primary' : 'answer-option'}
                disabled={answering.isBusy}
                onClick={() => answering.pick(choice)}
              >
                <kbd aria-hidden="true">{index + 1}</kbd>
                <span>
                  <strong>{choice.label}</strong>
                </span>
              </button>
            ))}
            {(question?.parts.length ?? 0) < 2 && <OwnOption number={choices.length + 1} onSend={answering.write} />}
            <Problem>{answering.problem}</Problem>
          </>
        )
      )}
      {answering.why !== null && <small className="ask-final">{answering.why}</small>}
    </section>
  )
}

function OwnOption({ number, onSend }: { number: number; onSend: (words: string) => void }): ReactNode {
  const [words, setWords] = useState('')
  return (
    <form
      className="answer-option own-answer"
      onSubmit={(event) => {
        event.preventDefault()
        if (words.trim() !== '') {
          onSend(words.trim())
        }
      }}
    >
      <kbd aria-hidden="true">{number}</kbd>
      <input
        type="text"
        aria-label="Your own answer"
        placeholder="Something else"
        maxLength={8000}
        value={words}
        onChange={(event) => setWords(event.target.value)}
      />
      {words.trim() !== '' && (
        <button type="submit" className="button primary">
          Send
        </button>
      )}
    </form>
  )
}

function Composer({ view }: { view: BotView }): ReactNode {
  const { data } = useConsole()
  const { noteMessage } = useView()
  const { machineId, id, name } = view
  const { act, isBusy, problem } = useAction(machineId)
  const [text, setText] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const why = whyNoActions(data, machineId)
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  const isAway = host === undefined || hostState(host) !== 'online'

  useLayoutEffect(() => {
    if (field.current) {
      field.current.style.height = ''
      field.current.style.height = `${Math.min(field.current.scrollHeight, MOST_LINES_PX)}px`
    }
  }, [text])

  const send = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    const words = text.trim()
    if (isBusy || words === '') {
      return
    }
    const result = await act({ do: 'bot.message', botId: id, text: words })
    if (result.ok) {
      const place = result.action.state === 'waiting' ? `Held until ${machineLabel(data, machineId)} is back` : 'Sent'
      noteMessage({ machineId, id }, words, `${place}, ${formatClock(Date.now())}`)
      setText('')
    }
  }
  return (
    <form className="composer" onSubmit={(event) => void send(event)} aria-busy={isBusy}>
      <Problem>{problem}</Problem>
      <div className="composer-box">
        <textarea
          ref={field}
          rows={1}
          aria-label={`Message ${name}`}
          placeholder={`${view.tone === 'working' ? 'Guide' : 'Message'} ${name}`}
          maxLength={8000}
          disabled={why !== null}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            const isPhone = window.matchMedia('(pointer: coarse)').matches
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !isPhone) {
              event.preventDefault()
              void send()
            }
          }}
        />
        <div className="composer-bar">
          <small>{why ?? (isAway ? 'Waits up to 24 hours' : `Goes to ${machineLabel(data, machineId)}`)}</small>
          <button type="submit" className="round-button" aria-label="Send" disabled={isBusy || text.trim() === ''}>
            <Icon name="send" size={16} />
          </button>
        </div>
      </div>
    </form>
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

function CrewEnd({ tone, label, name }: { tone: Tone; label: string; name: string }): ReactNode {
  return (
    <p className="crew-bot">
      <Glyph tone={tone} />
      <span>
        <small>{label}</small>
        <strong>{name}</strong>
      </span>
    </p>
  )
}

/** Who gave it the work, who helps with it, and what comes after. */
function Crew({ view, now }: { view: BotView; now: WorkEntry | undefined }): ReactNode {
  const { data } = useConsole()
  const { machineId, id, name, tone, word } = view
  const giver = botsOf(data).find((bot) => bot.machineId === machineId && bot.name === now?.handedBy)
  const workers = now?.steps ?? []
  const waiting = openWorkOf(data, machineId, id).filter((entry) => entry !== now)
  return (
    <div className="messages crew">
      <div className="crew-line">
        {giver === undefined ? (
          <CrewEnd tone="good" label="Got it from" name={now?.handedBy ?? 'You'} />
        ) : (
          <CrewBot view={giver} label="Got it from" />
        )}
        <div className="crew-now">
          <header>
            <Orb tone={tone} size={20} />
            <strong>{name}</strong>
            <State tone={tone}>{word}</State>
          </header>
          <p>{now?.title ?? 'Nothing right now'}</p>
        </div>
        {workers.length > 0 && (
          <>
            <p className="crew-count">
              {count(workers.length, 'worker')}, {workers.filter(({ state }) => state === 'working').length} working
            </p>
            <Helpers entry={now} />
          </>
        )}
        <CrewEnd tone="todo" label="After this" name={now === undefined ? 'Nothing planned' : 'It is done'} />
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

export function ChatPanel({ target }: { target: Target | null }): ReactNode {
  const { data, select } = useConsole()
  const { messages } = useView()
  const [shown, setShown] = useState<View>('chat')
  const end = useRef<HTMLDivElement>(null)
  const bots = botsOf(data)
  const view = bots.find((bot) => target !== null && targetKey(bot) === targetKey(target)) ?? bots[0]
  const sent = view === undefined ? [] : (messages[targetKey(view)] ?? [])
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [sent.length])

  if (view === undefined) {
    return (
      <div className="messages">
        <p className="muted">Your bots show up here once a computer has connected.</p>
      </div>
    )
  }
  const { machineId, id, name } = view
  const work = openWorkOf(data, machineId, id)
  const asking = work.find((entry) => entry.state === 'needs_you')
  const first = work[0]
  const top = first === undefined ? undefined : topOf(data, first)
  return (
    <>
      <BotHead key={targetKey(view)} view={view} />
      <div className="chat-tabs">
        <span className="chat-views" role="tablist" aria-label="View">
          {VIEWS.map(({ key, label }) => (
            <button key={key} type="button" role="tab" aria-selected={shown === key} onClick={() => setShown(key)}>
              {label}
            </button>
          ))}
        </span>
        {top !== undefined && (
          <button
            type="button"
            className="chat-work"
            title={top.title}
            onClick={() => select({ kind: 'work', machineId, id: top.id })}
          >
            <Glyph tone={leadState(data, top).tone} size={12} />
            <span>{top.title}</span>
          </button>
        )}
      </div>
      {shown === 'crew' ? (
        <Crew view={view} now={first} />
      ) : (
        <div className="messages">
          <p className="muted">
            {shown === 'chat'
              ? `${name}’s side of this chat still stays in Kairo. Its replies come here with a later step.`
              : `What ${name} does, step by step, still stays in Kairo. It comes here with a later step.`}
          </p>
          {shown === 'activity' && <SentLately machineId={machineId} target={id} />}
          {shown === 'chat' &&
            sent.map((message, index) => (
              <div key={index} className="message mine">
                {message.text}
                <small>{message.note}</small>
              </div>
            ))}
          <div ref={end} />
        </div>
      )}
      {asking !== undefined && <AskCard key={questionKey(asking)} entry={asking} />}
      <Composer key={`write/${targetKey(view)}`} view={view} />
    </>
  )
}
