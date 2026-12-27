import type { ReactNode } from 'react'
import { useConsole, type WorkEntry } from './console-data.js'
import { Glyph, State } from './console-icons.js'
import { formatExact, formatWhen } from './console-text.js'
import { mention } from './entity-mention.js'
import { asOf, blockerOf, ownerLabel, stamp, tasksOf, workState } from './work-data.js'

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
      {formatWhen(iso).toLowerCase()}
    </time>
  )
}

// What this waits for, by name, with a look at it that saves opening it and coming back.
export function WaitsFor({ entry }: { entry: WorkEntry }): ReactNode {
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

function Doing({ entry, tasks }: { entry: WorkEntry; tasks: readonly WorkEntry[] }): ReactNode {
  const now = tasks.find((task) => task.state === 'working')
  if (now !== undefined) {
    return <small>{now.title}</small>
  }
  const held = [entry, ...tasks].find((one) => one.state === 'waiting' && (one.waitsOn ?? one.waitsFor))
  if (held !== undefined) {
    return (
      <small>
        <WaitsFor entry={held} />
      </small>
    )
  }
  return entry.question ? <small className="clip">{entry.question.text || entry.question.parts[0]?.prompt}</small> : null
}

export function WorkCard({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, select, selection } = useConsole()
  const { tone, word } = workState(data, entry)
  const tasks = entry.kind === 'objective' ? tasksOf(data, entry) : []
  const steps = tasks.length > 0 ? tasks : (entry.steps ?? [])
  const done = steps.filter((step) => step.state === 'done').length
  const isOpen =
    selection?.kind === 'work' && selection.machineId === entry.machineId && selection.id === entry.id
  return (
    <button
      type="button"
      className="work-card"
      aria-expanded={isOpen}
      onClick={() => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
    >
      <strong>{entry.title}</strong>
      <Doing entry={entry} tasks={tasks} />
      {steps.length > 1 && (
        <span className="work-steps" role="img" aria-label={`${done} of ${steps.length} steps done`}>
          {steps.map((step, index) => (
            <i key={index} className={step.state} />
          ))}
        </span>
      )}
      <span className="work-foot">
        <Glyph tone={tone} size={12} />
        <span className="visually-hidden">{word}, </span>
        <span>{ownerLabel(data, entry)}</span>
        <WorkTime entry={entry} />
      </span>
    </button>
  )
}
