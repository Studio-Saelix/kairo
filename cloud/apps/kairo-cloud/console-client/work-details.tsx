import type { ReactNode } from 'react'
import { Moment } from './cloud-pages.js'
import { machineLabel, useConsole, type WorkEntry } from './console-data.js'
import { Glyph, State } from './console-icons.js'
import { agentName, count } from './console-text.js'
import { Fact, Facts, Outside } from './page-parts.js'
import { PullRequestNumbers, PullRequests } from './pull-requests.js'
import { botName, findWork, hostWord, isClosed, stamp, tasksOf, workState } from './work-data.js'
import { WaitsFor, When, WorkState } from './work-parts.js'

function Question({ question }: { question: NonNullable<WorkEntry['question']> }): ReactNode {
  return (
    <section className="question">
      <h3>It asks you</h3>
      {question.text !== '' && <p>{question.text}</p>}
      {question.parts.map((part) => (
        <div key={part.prompt}>
          <p>{part.prompt}</p>
          <ul>
            {part.options.map((option, index) => (
              <li key={option}>
                {option}
                {index === part.recommended && <small>Suggested</small>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="fine-print">Answer it in Kairo, on the desktop or your phone.</p>
    </section>
  )
}

function Tasks({ tasks }: { tasks: readonly WorkEntry[] }): ReactNode {
  const { data, select } = useConsole()
  const done = tasks.filter((task) => task.state === 'done').length
  return (
    <section>
      <h3>
        {done} of {count(tasks.length, 'step')} done
      </h3>
      <ul className="links steps">
        {tasks.map((task) => {
          const { tone, word } = workState(data, task)
          return (
            <li key={task.id}>
              <button
                type="button"
                onClick={() => select({ kind: 'work', machineId: task.machineId, id: task.id })}
              >
                <Glyph tone={tone} />
                <span>
                  {task.title}
                  <small>
                    {task.state === 'waiting' && task.waitsOn ? <WaitsFor entry={task} /> : word}
                    <PullRequestNumbers entry={task} />
                  </small>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Workers({ entry, steps }: { entry: WorkEntry; steps: NonNullable<WorkEntry['steps']> }): ReactNode {
  const { data } = useConsole()
  return (
    <section>
      <h3>{count(steps.length, 'worker')}</h3>
      <ul className="steps plain">
        {steps.map((step, index) => {
          const { tone, word } = workState(data, { ...entry, state: step.state })
          return (
            <li key={index}>
              <Glyph tone={tone} />
              <span>
                {step.title ?? 'Untitled step'}
                <small>{step.agent === undefined ? word : `${word}, ${agentName(step.agent)}`}</small>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

const ISSUE_TONES = {
  backlog: 'todo',
  unstarted: 'todo',
  started: 'good',
  completed: 'done',
  canceled: 'quiet'
} as const

function Issue({ issue }: { issue: NonNullable<WorkEntry['issue']> }): ReactNode {
  const { key, title, url, state, readAt } = issue
  return (
    <>
      {url === undefined ? key : <Outside href={url}>{key}</Outside>}
      {title !== undefined && <small> {title}</small>}
      {state !== undefined && (
        <div className="issue-state">
          <State tone={state.type === undefined ? 'quiet' : ISSUE_TONES[state.type]}>{state.name}</State>
          {readAt !== undefined && (
            <small>
              Read <When at={readAt} />
            </small>
          )}
        </div>
      )}
    </>
  )
}

export function WorkDetails({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, select } = useConsole()
  const { isFresh, reportedAt } = hostWord(data, entry.machineId)
  const { botId, machineId, issue } = entry
  const parent = entry.parentId === undefined ? undefined : findWork(data, machineId, entry.parentId)
  const tasks = entry.kind === 'objective' ? tasksOf(data, entry) : []
  return (
    <>
      {entry.question && <Question question={entry.question} />}
      <Facts>
        <Fact label="State">
          <WorkState entry={entry} />
        </Fact>
        {entry.state === 'waiting' && (entry.waitsFor ?? entry.waitsOn) !== undefined && (
          <Fact label="Why">
            <WaitsFor entry={entry} />
          </Fact>
        )}
        {parent !== undefined && (
          <Fact label="Part of">
            <button
              type="button"
              className="link"
              onClick={() => select({ kind: 'work', machineId, id: parent.id })}
            >
              {parent.title}
            </button>
          </Fact>
        )}
        {botId !== undefined && (
          <Fact label="Bot">
            <button type="button" className="link" onClick={() => select({ kind: 'bot', machineId, botId })}>
              {botName(data, machineId, botId) ?? 'A bot'}
            </button>
          </Fact>
        )}
        {entry.handedBy !== undefined && <Fact label="Handed over by">{entry.handedBy}</Fact>}
        <Fact label="Host">
          <button type="button" className="link" onClick={() => select({ kind: 'host', machineId })}>
            {machineLabel(data, machineId)}
          </button>
        </Fact>
        {issue !== undefined && (
          <Fact label="Miotsu issue">
            <Issue issue={issue} />
          </Fact>
        )}
        <Fact label="Added">
          <Moment at={stamp(entry.createdAt)} />
        </Fact>
        <Fact label={isClosed(entry) ? 'Closed' : 'Last change'}>
          <Moment at={stamp(entry.closedAt ?? entry.changedAt)} />
        </Fact>
      </Facts>
      {tasks.length > 0 && <Tasks tasks={tasks} />}
      {entry.steps !== undefined && <Workers entry={entry} steps={entry.steps} />}
      <PullRequests entry={entry} />
      <p className="fine-print">
        {isFresh || reportedAt === null ? (
          'Kept true by its host, which reports every minute.'
        ) : (
          <>
            Its host was last heard from <Moment at={reportedAt} />, so this may have moved on.
          </>
        )}
      </p>
    </>
  )
}
