import { useState, type ReactNode } from 'react'
import { useConsole, type WorkEntry } from './console-data.js'
import { Glyph, Icon, State } from './console-icons.js'
import { agentName, ago, count, formatClock, formatExact, formatSpan, spelled } from './console-text.js'
import { mention } from './entity-mention.js'
import { asOf, blockerOf, botName, hostWord, stamp, tasksOf, workState } from './work-data.js'
import { MachineName } from './cloud-parts.js'
import { STAGES, currentStage } from './work-stages.js'
import { leadOf, leadState, sinceChange, waitersOf } from './work-story.js'

export function WorkState({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const { tone, word } = workState(data, entry)
  return <State tone={tone}>{word}</State>
}

export function WorkTime({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const at = stamp(entry.closedAt ?? entry.changedAt)
  return (
    <time dateTime={at} title={formatExact(at)}>
      {asOf(data, entry)}
    </time>
  )
}

/** When a host read something elsewhere, as part of a sentence. */
export function When({ at }: { at: number }): ReactNode {
  const iso = stamp(at)
  return (
    <time dateTime={iso} title={formatExact(iso)}>
      {ago(iso)}
    </time>
  )
}

// What this waits for, by name, with a look at it that saves opening it and coming back.
function WaitsFor({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const blocker = blockerOf(data, entry)
  if (blocker !== undefined) {
    return (
      <>
        Waits for{' '}
        <span {...mention({ kind: 'work', machineId: blocker.machineId, id: blocker.id })}>{blocker.title}</span>
      </>
    )
  }
  return entry.waitsFor === undefined ? null : <>Waits for {entry.waitsFor}</>
}

/** Where it stands, in one sentence. */
export function Story({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const lead = leadOf(data, entry)
  const bot = lead.botId === undefined ? undefined : botName(data, lead.machineId, lead.botId)
  const { isFresh, reportedAt } = hostWord(data, entry.machineId)
  if (!isFresh && reportedAt !== null && lead.state !== 'done') {
    return (
      <>
        Last heard {bot !== undefined && `from ${bot} `}at {formatClock(Date.parse(reportedAt))}.{' '}
        <MachineName machineId={entry.machineId} /> can’t be reached.
      </>
    )
  }
  const waiting = waitersOf(data, entry).length
  const running = [...tasksOf(data, entry), ...(entry.steps ?? [])].filter(({ state }) => state === 'working').length
  switch (lead.state) {
    case 'needs_you':
      return `${bot ?? 'It'} waits for your answer.`
    case 'waiting':
      return lead.waitsOn || lead.waitsFor ? (
        <>
          <WaitsFor entry={lead} />.
        </>
      ) : (
        'It waits.'
      )
    case 'failed':
      return 'It failed, and nobody has picked it up again.'
    case 'planned':
      return bot === undefined ? 'It hasn’t started yet.' : `${bot} is next.`
    case 'working':
      if (waiting > 0) {
        return `${spelled(waiting)} ${waiting === 1 ? 'other waits' : 'others wait'} for this to finish.`
      }
      if (running > 1) {
        return `${count(running, 'part')} running side by side.`
      }
      return lead === entry
        ? `${bot ?? 'It'} has been on this for ${formatSpan(sinceChange(lead))}.`
        : `“${lead.title}” has run for ${formatSpan(sinceChange(lead))}.`
    default:
      return 'Everything is done.'
  }
}

/** Its stage, where a linked issue tells it, and how long it has been so. */
export function StageAndSpan({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const stage = currentStage(data, entry)
  const span = formatSpan(sinceChange(leadOf(data, entry)))
  return stage === undefined ? span : `${STAGES[stage]}, ${span}`
}

/** Work in a list: what it is, where it stands, and for how long. */
export function WorkRows({ entries }: { entries: readonly WorkEntry[] }): ReactNode {
  const { data, select } = useConsole()
  return (
    <div className="rows">
      {entries.map((entry) => {
        const { tone, word } = leadState(data, entry)
        return (
          <button
            key={`${entry.machineId}/${entry.id}`}
            type="button"
            className="row row-work"
            onClick={() => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
          >
            <Glyph tone={tone} />
            <span>
              <strong>{entry.title}</strong>
              <small>
                <Story entry={entry} />
              </small>
            </span>
            <span className="row-end">
              <span>{word}</span>
              <small>
                <StageAndSpan entry={entry} />
              </small>
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** The workers on it, each with how it stands. */
export function Helpers({ entry }: { entry: WorkEntry | undefined }): ReactNode {
  const { data } = useConsole()
  return entry === undefined ? null : (
    <ul className="helpers">
      {(entry.steps ?? []).map((step, index) => {
        const { tone, word } = workState(data, { ...entry, state: step.state })
        return (
          <li key={index}>
            <Glyph tone={tone} />
            <span>
              <strong>{step.title ?? 'Untitled step'}</strong>
              <small>{word}</small>
            </span>
            <small>{step.agent === undefined ? '' : agentName(step.agent)}</small>
          </li>
        )
      })}
    </ul>
  )
}

function CardSteps({ steps }: { steps: readonly { key: string; title: string; entry: WorkEntry }[] }): ReactNode {
  const { data } = useConsole()
  return (
    <ol className="card-list">
      {steps.map(({ key, title, entry }) => {
        const { tone, word } = workState(data, entry)
        return (
          <li key={key}>
            <Glyph tone={tone} size={12} />
            <span>{title}</span>
            <small>{word}</small>
          </li>
        )
      })}
    </ol>
  )
}

/** A card that opens to its steps, each with how it stands. */
export function WorkCard({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, select } = useConsole()
  const [isOpen, setOpen] = useState(false)
  const { tone } = leadState(data, entry)
  const steps = [
    ...tasksOf(data, entry).map((task) => ({ key: task.id, title: task.title, entry: task })),
    ...(entry.steps ?? []).map((step, index) => ({
      key: String(index),
      title: step.title ?? 'Untitled step',
      entry: { ...entry, state: step.state }
    }))
  ]
  const done = steps.filter((step) => step.entry.state === 'done').length
  return (
    <div className="card">
      <button
        type="button"
        className="card-open"
        onClick={() => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
      >
        <strong>{entry.title}</strong>
        <small>
          <Story entry={entry} />
        </small>
      </button>
      {steps.length === 0 ? (
        <p className="card-foot">
          <Glyph tone={tone} />
          <small>
            <StageAndSpan entry={entry} />
          </small>
        </p>
      ) : (
        <button type="button" className="card-foot" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Glyph tone={tone} />
          <small>
            <StageAndSpan entry={entry} />
          </small>
          <span className="card-steps" aria-hidden="true">
            {steps.map((step) => (
              <i
                key={step.key}
                className={step.entry.state === 'done' ? 'done' : step.entry.state === 'planned' ? undefined : 'moving'}
              />
            ))}
          </span>
          <small>
            {done} of {steps.length}
          </small>
          <Icon name="chevron" size={13} />
        </button>
      )}
      {isOpen && <CardSteps steps={steps} />}
    </div>
  )
}
