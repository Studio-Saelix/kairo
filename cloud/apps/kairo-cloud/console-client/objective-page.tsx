import { useState, type ReactNode } from 'react'
import { Problem, useAction } from './action-parts.js'
import { whyNoActions } from './console-actions.js'
import { useConsole, type ConsoleData, type WorkEntry } from './console-data.js'
import { Icon, State } from './console-icons.js'
import type { Target } from './console-routes.js'
import { formatClock } from './console-text.js'
import { useView } from './console-view.js'
import { Empty, Fold, Loaded, Outside, PageHead, Section } from './page-parts.js'
import { PullRequests } from './pull-requests.js'
import { AnswerTrack, Answers, leadQuestion, questionKey, sentAnswer } from './question-answers.js'
import {
  blockerOf,
  botName,
  findWork,
  hostWord,
  isClosed,
  isInLine,
  issuesIn,
  ownerLabel,
  shortKey,
  stamp,
  tasksOf,
  toolOf
} from './work-data.js'
import { WorkFlow } from './work-flow.js'
import { Story, WorkRows } from './work-parts.js'
import { STAGES, currentStage } from './work-stages.js'
import { leadOf, leadState, projectOf, topOf, waitersOf } from './work-story.js'

const FIRST_WAITERS = 5

function YourAnswer({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const { answers } = useView()
  const words = answers[questionKey(entry)]
  const isAnswered = words !== undefined || sentAnswer(data, entry) !== undefined
  return (
    <Section title="Your answer">
      <p className="lead">{leadQuestion(entry)}</p>
      {isAnswered ? <AnswerTrack entry={entry} words={words} /> : <Answers entry={entry} />}
    </Section>
  )
}

/** Each of these is a message to the bot that has the work now. */
function Help({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const { act, isBusy, problem } = useAction(entry.machineId)
  const [said, setSaid] = useState('')
  const lead = leadOf(data, entry)
  const { machineId, botId } = lead.botId === undefined ? entry : lead
  const why = whyNoActions(data, machineId)
  const name = botId === undefined ? undefined : (botName(data, machineId, botId) ?? 'the bot')
  if (botId === undefined) {
    return (
      <p className="muted">
        Its host doesn’t say which bot works on it, so there is nobody to message.
      </p>
    )
  }
  const tell = async (text: string): Promise<void> => {
    const result = await act(
      { do: 'bot.message', botId, text },
      { done: `${name} has your message.` }
    )
    if (result.ok) {
      setSaid(text)
    }
  }
  const isAway = !hostWord(data, machineId).isFresh
  return (
    <>
      <div className="buttons">
        {lead.state !== 'needs_you' && (
          <button
            type="button"
            className="button"
            disabled={isBusy || why !== null}
            onClick={() => void tell(`How is “${entry.title}” going?`)}
          >
            <Icon name="chat" size={15} />
            {isAway ? 'Ask when back' : `Ask ${name}`}
          </button>
        )}
        {(lead.state === 'waiting' || lead.state === 'working') && (
          <button
            type="button"
            className="button"
            disabled={isBusy || why !== null}
            onClick={() => void tell(`Please put “${entry.title}” first.`)}
          >
            <Icon name="event" size={15} />
            Put this first
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={isBusy || why !== null}
          onClick={() => void tell(`Please pause “${entry.title}” after the current step.`)}
        >
          <Icon name="pause" size={15} />
          Pause after this step
        </button>
      </div>
      <Problem>{problem}</Problem>
      <p className="muted note" role="status">
        {why ??
          (said === ''
            ? 'Each of these is a message to a bot. The host decides what it accepts.'
            : `Sent as a message: ${said}`)}
      </p>
    </>
  )
}

function HandedOver({ parts }: { parts: readonly WorkEntry[] }): ReactNode {
  const { data } = useConsole()
  const handed = parts.filter((part) => part.handedBy !== undefined)
  return handed.length === 0 ? (
    <p className="muted">Not handed over yet.</p>
  ) : (
    <ol className="handovers">
      {handed.map((part) => (
        <li key={part.id}>
          <span>
            <strong>{part.handedBy}</strong> to <strong>{ownerLabel(data, part)}</strong>
          </span>
          <small>{part.title}</small>
          <time dateTime={stamp(part.createdAt)}>{formatClock(part.createdAt)}</time>
        </li>
      ))}
    </ol>
  )
}

function Issues({ entry, parts }: { entry: WorkEntry; parts: readonly WorkEntry[] }): ReactNode {
  const { select } = useConsole()
  const issues = parts.flatMap((part) =>
    part.issue === undefined ? [] : [{ part, issue: part.issue }]
  )
  if (issues.length === 0) {
    return (
      <Section title={entry.kind === 'objective' ? `In ${toolOf(entry)}` : 'Issues'}>
        <p className="muted">No issue is linked.</p>
      </Section>
    )
  }
  return [...new Set(issues.map(({ issue }) => toolOf(issue)))].map((tool) => (
    <Section key={tool} title={issuesIn(tool)} note={<small>Titles and plans stay there</small>}>
      <div className="rows">
        {issues
          .filter(({ issue }) => toolOf(issue) === tool)
          .map(({ part, issue: { key, title, url } }) => (
            <div key={key} className="row row-issue">
              <small className="mono" title={key}>
                {url === undefined ? shortKey(key) : <Outside href={url}>{shortKey(key)}</Outside>}
              </small>
              <button
                type="button"
                className="title-button"
                onClick={() =>
                  select({ kind: 'issue', machineId: part.machineId, workId: part.id })
                }
              >
                <strong>{title ?? 'Not read yet'}</strong>
                <Icon name="chevron" size={13} />
              </button>
            </div>
          ))}
      </div>
    </Section>
  ))
}

/** Someone worked on it, nothing open is on GitHub for it yet, and its computer can make one. */
function canMakePull(data: ConsoleData, part: WorkEntry): boolean {
  const hasOpen = part.pullRequests?.some(
    ({ state }) => state === undefined || state === 'open' || state === 'draft'
  )
  const isStarted =
    part.kind === 'item'
      ? part.steps !== undefined
      : part.kind === 'task' && part.state !== 'planned'
  return (
    isStarted && !hasOpen && !isClosed(part) && whyNoActions(data, part.machineId, 'pulls') === null
  )
}

function Objective({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, select } = useConsole()
  const parts = [entry, ...tasksOf(data, entry)]
  const lead = leadOf(data, entry)
  const { tone, word } = leadState(data, entry)
  const stage = currentStage(data, entry)
  const next = tasksOf(data, entry).filter(
    (task) => task !== lead && (task.state === 'planned' || isInLine(data, task))
  )
  const blocker = blockerOf(data, lead)
  const blocking = blocker === undefined ? undefined : topOf(data, blocker)
  const isBlockedElsewhere = blocking !== undefined && blocking.id !== entry.id
  const waiters = isBlockedElsewhere ? [blocking] : waitersOf(data, entry)
  const pulls = parts.filter((part) => part.pullRequests !== undefined)
  const unmade = parts.filter((part) => canMakePull(data, part))
  return (
    <>
      <PageHead
        title={entry.title}
        lede={[
          projectOf(data, entry),
          entry.kind === 'objective' ? `${toolOf(entry)} objective` : ownerLabel(data, entry)
        ]
          .filter(Boolean)
          .join(', ')}
        end={
          <State tone={tone}>
            {word}
            {stage !== undefined && ` in ${STAGES[stage]}`}
          </State>
        }
      />
      <div className="flow">
        <p className="lead">
          <Story entry={entry} />
          {next.length > 0 &&
            ` After this: ${next
              .slice(0, 3)
              .map((task) => task.title.toLowerCase())
              .join(', then ')}.`}
        </p>
        <WorkFlow entry={entry} />
      </div>
      <div className="columns even">
        <div>
          {lead.state === 'needs_you' && <YourAnswer entry={lead} />}
          {waiters.length > 0 && (
            <Section title={isBlockedElsewhere ? 'Waits for' : 'Waiting for this'}>
              <WorkRows entries={waiters.slice(0, FIRST_WAITERS)} />
              {waiters.length > FIRST_WAITERS && (
                <Fold label={`${waiters.length - FIRST_WAITERS} more`}>
                  <WorkRows entries={waiters.slice(FIRST_WAITERS)} />
                </Fold>
              )}
            </Section>
          )}
          {!isClosed(entry) && (
            <Section title="Where you can help">
              <Help entry={entry} />
            </Section>
          )}
        </div>
        <div className="well">
          <Section title="Handed over">
            <HandedOver parts={parts} />
          </Section>
          <Issues entry={entry} parts={parts} />
          {pulls.length + unmade.length > 0 && (
            <Section title="On GitHub">
              {pulls.map((part) => (
                <PullRequests key={part.id} entry={part} />
              ))}
              {unmade.map(({ machineId, id, title }) => (
                <button
                  key={id}
                  type="button"
                  className="button"
                  onClick={() => select({ kind: 'new-pull', machineId, workId: id })}
                >
                  Create pull request{unmade.length > 1 && ` for ${title}`}
                </button>
              ))}
            </Section>
          )}
        </div>
      </div>
    </>
  )
}

export function ObjectivePage({ target }: { target: Target | null }): ReactNode {
  const { data } = useConsole()
  const found = target === null ? undefined : findWork(data, target.machineId, target.id)
  return (
    <Loaded resource={data.work} what="this work">
      {() =>
        found === undefined ? (
          <>
            <PageHead title="No longer listed" />
            <Empty>Its host dropped it, or it closed more than seven days ago.</Empty>
          </>
        ) : (
          <Objective entry={topOf(data, found)} />
        )
      }
    </Loaded>
  )
}
