import type { ReactNode } from 'react'
import { Moment } from './cloud-pages.js'
import { machineLabel, useConsole, type WorkEntry } from './console-data.js'
import { Glyph } from './console-icons.js'
import { agentName, count } from './console-text.js'
import { Fact, Facts } from './page-parts.js'
import { botName, findWork, hostWord, isClosed, stamp, tasksOf, workState } from './work-data.js'
import { WaitsFor, WorkState } from './work-parts.js'

const PR_STATES = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' } as const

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
                  <small>{task.state === 'waiting' && task.waitsOn ? <WaitsFor entry={task} /> : word}</small>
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

function Outside({ href, children }: { href: string; children: ReactNode }): ReactNode {
  return (
    <a className="link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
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
            {issue.url === undefined ? issue.key : <Outside href={issue.url}>{issue.key}</Outside>}
            {issue.title !== undefined && <small> {issue.title}</small>}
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
      {entry.pullRequests !== undefined && (
        <section>
          <h3>{count(entry.pullRequests.length, 'pull request')}</h3>
          <ul className="rules">
            {entry.pullRequests.map((pr) => (
              <li key={pr.url}>
                <Outside href={pr.url}>{pr.ref}</Outside>
                {pr.state !== undefined && <small>{PR_STATES[pr.state]}</small>}
              </li>
            ))}
          </ul>
        </section>
      )}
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
