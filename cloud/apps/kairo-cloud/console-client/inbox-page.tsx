import type { ReactNode } from 'react'
import { SentLately } from './action-parts.js'
import { hostLabel, useConsole, type WorkEntry } from './console-data.js'
import { Glyph, Icon } from './console-icons.js'
import { isTarget, targetPath, type Target } from './console-routes.js'
import { formatClock, formatSpan, formatWhen, spelled } from './console-text.js'
import { useView } from './console-view.js'
import { updatesOf, type Update } from './inbox-updates.js'
import { Loaded, NotReported, PageHead } from './page-parts.js'
import {
  AnswerTrack,
  Answers,
  choicesOf,
  questionKey,
  questionText,
  questionTitle,
  sentAnswer
} from './question-answers.js'
import { hostWord, itemIdOf, ownerLabel, stamp, workState } from './work-data.js'
import { projectOf, questionsOf, sinceChange, topOf, waitersOf } from './work-story.js'

const PHONE_WIDTH = 860

function About({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  return [
    projectOf(data, topOf(data, entry)),
    ownerLabel(data, entry),
    `${formatSpan(sinceChange(entry))} ago`
  ]
    .filter(Boolean)
    .join(', ')
}

function WaitingOnIt({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const waiting = waitersOf(data, entry)
  return waiting.length === 0 ? (
    <p className="muted">Nothing else waits for this.</p>
  ) : (
    <ul className="checks">
      {waiting.map((other) => (
        <li key={other.id}>
          <Glyph tone="todo" />
          {other.title}, by {ownerLabel(data, other)}
        </li>
      ))}
    </ul>
  )
}

function Decision({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, go, select, openChat } = useConsole()
  const { answers, isSnoozed, snooze } = useView()
  const { machineId, botId, question } = entry
  const words = answers[questionKey(entry)]
  const isAnswered = words !== undefined || sentAnswer(data, entry) !== undefined
  const text = questionText(entry)
  const bot = ownerLabel(data, entry)
  const key = `${machineId}/${entry.id}`
  const top = topOf(data, entry)
  return (
    <article className="decision">
      <button type="button" className="link inbox-back" onClick={() => go('/admin/inbox')}>
        <Icon name="back" size={15} />
        Inbox
      </button>
      <p className="muted">
        <About entry={entry} />
      </p>
      <h2>{questionTitle(entry)}</h2>
      {text !== '' && <p className="lead">{text}</p>}
      {isAnswered ? <AnswerTrack entry={entry} words={words} /> : <Answers entry={entry} />}
      {!isAnswered && question && question.undoable !== true && (
        <p className="muted note">
          It may not be undone, so it takes your authenticator code first.
        </p>
      )}
      <h3>What {bot} checked</h3>
      <NotReported />
      <h3>What follows</h3>
      {choicesOf(entry).length === 0 ? (
        <NotReported />
      ) : (
        <dl className="follows">
          {choicesOf(entry).map(({ label }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <NotReported />
              </dd>
            </div>
          ))}
        </dl>
      )}
      <h3>Waiting on it</h3>
      <WaitingOnIt entry={entry} />
      <SentLately machineId={machineId} target={itemIdOf(entry)} />
      <div className="buttons">
        <button
          type="button"
          className="button"
          onClick={() => select({ kind: 'work', machineId, id: top.id })}
        >
          <Icon name="board" size={15} />
          {top.title}
        </button>
        {botId !== undefined && (
          <button
            type="button"
            className="button"
            onClick={() => openChat({ machineId, id: botId })}
          >
            <Icon name="chat" size={15} />
            Ask {bot}
          </button>
        )}
        {!isAnswered && (
          <button type="button" className="button plain" onClick={() => snooze(key)}>
            <Icon name="snooze" size={15} />
            {isSnoozed(key) ? 'Bring back' : 'Until tomorrow'}
          </button>
        )}
      </div>
    </article>
  )
}

function Decisions({
  entries,
  open
}: {
  entries: readonly WorkEntry[]
  open: WorkEntry | undefined
}): ReactNode {
  const { data, go } = useConsole()
  const { answers } = useView()
  return (
    <ul className="entries">
      {entries.map((entry) => {
        const words = answers[questionKey(entry)]
        const isAnswered = words !== undefined || sentAnswer(data, entry) !== undefined
        const { isFresh, reportedAt } = hostWord(data, entry.machineId)
        const about = [
          [projectOf(data, topOf(data, entry)), ownerLabel(data, entry)].filter(Boolean).join(', '),
          isAnswered
            ? words === undefined
              ? 'You answered.'
              : `You answered “${words}”.`
            : undefined,
          isFresh || reportedAt === null
            ? undefined
            : `Last heard ${formatClock(Date.parse(reportedAt))}.`
        ]
        return (
          <li key={questionKey(entry)}>
            <button
              type="button"
              className="entry"
              aria-pressed={entry === open}
              onClick={() =>
                go(targetPath('/admin/inbox', { machineId: entry.machineId, id: entry.id }))
              }
            >
              <Glyph tone={isAnswered ? 'done' : workState(data, entry).tone} />
              <span>
                <strong>{questionTitle(entry)}</strong>
                <small>{about.filter(Boolean).join('. ')}</small>
              </span>
              <small className="entry-time">{formatSpan(sinceChange(entry))}</small>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function Updates({ updates }: { updates: readonly Update[] }): ReactNode {
  const { select } = useConsole()
  const { isRead, markRead } = useView()
  const hasNew = updates.some((update) => !isRead(update.key, update.at))
  return (
    <>
      <div className="entries-head">
        <h2>Updates</h2>
        {hasNew && (
          <button type="button" className="link" onClick={() => markRead('all')}>
            Mark all as read
          </button>
        )}
      </div>
      <ul className="entries">
        {updates.map((update) => (
          <li key={update.key}>
            <button
              type="button"
              className={isRead(update.key, update.at) ? 'entry' : 'entry unread'}
              onClick={() => {
                markRead([update.key])
                select(
                  update.work === undefined
                    ? { kind: 'host', machineId: update.machineId }
                    : { kind: 'work', ...update.work }
                )
              }}
            >
              <Glyph tone={update.tone} />
              <span>
                <strong>{update.title}</strong>
                <small>{update.about}</small>
              </span>
              <small className="entry-time">{formatWhen(stamp(update.at))}</small>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

export function InboxPage({ target }: { target: Target | null }): ReactNode {
  const { data } = useConsole()
  const { project, box, boxHost, isRead, isSnoozed, answers } = useView()
  const isHere = ({ machineId }: { machineId: string }): boolean =>
    boxHost === '' || boxHost === machineId
  const asking = questionsOf(data, project).filter(isHere)
  const isAside = (entry: WorkEntry): boolean => isSnoozed(`${entry.machineId}/${entry.id}`)
  const isToDecide = (entry: WorkEntry): boolean =>
    !isAside(entry) &&
    answers[questionKey(entry)] === undefined &&
    sentAnswer(data, entry) === undefined
  const shown =
    box === 'updates'
      ? []
      : asking.filter((entry) => (box === 'snoozed' ? isAside(entry) : !isAside(entry)))
  const updates = box === 'all' || box === 'updates' ? updatesOf(data, project).filter(isHere) : []
  const unread = updates.filter((update) => !isRead(update.key, update.at)).length
  const toDecide = asking.filter(isToDecide).length
  const picked = shown.find((entry) => isTarget(target, entry.machineId, entry.id))
  // On a phone the list comes first, so nothing is open there until someone picks it.
  const open = picked ?? (window.innerWidth > PHONE_WIDTH ? shown[0] : undefined)
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === boxHost)
  return (
    <div className={open === undefined ? 'inbox' : 'inbox has-open'}>
      <div className="inbox-list">
        <PageHead
          title="Inbox"
          lede={
            box === 'snoozed'
              ? 'Comes back tomorrow at 09:00'
              : host !== undefined
                ? `Only ${hostLabel(host)}`
                : `${toDecide === 0 ? 'Nothing' : spelled(toDecide)} to decide, ${unread} new ${unread === 1 ? 'update' : 'updates'}`
          }
        />
        <Loaded resource={data.work} what="the inbox">
          {() => (
            <>
              {shown.length > 0 && <Decisions entries={shown} open={open} />}
              {updates.length > 0 && <Updates updates={updates} />}
              {shown.length === 0 && updates.length === 0 && (
                <p className="nothing-here">Nothing here right now.</p>
              )}
            </>
          )}
        </Loaded>
      </div>
      <div className="inbox-side">
        {open === undefined ? (
          <p className="nothing-here">Choose a decision to see the case for it.</p>
        ) : (
          <Decision key={questionKey(open)} entry={open} />
        )}
      </div>
    </div>
  )
}
