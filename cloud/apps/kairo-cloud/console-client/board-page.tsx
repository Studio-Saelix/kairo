import type { ReactNode } from 'react'
import { useConsole, type WorkEntry } from './console-data.js'
import { Glyph, Icon, type Tone } from './console-icons.js'
import { count, formatSpan } from './console-text.js'
import { useView } from './console-view.js'
import { Empty, Fold, Loaded, PageHead, Section } from './page-parts.js'
import { isInLine, leftOutNotes, ownerLabel, tasksOf, whyNoWork } from './work-data.js'
import { StageAndSpan, WorkCard, WorkRows } from './work-parts.js'
import {
  STAGES,
  countStages,
  currentStage,
  flowLine,
  lastStage,
  slowestStage
} from './work-stages.js'
import {
  columnOf,
  isWorthALook,
  leadOf,
  leadState,
  openWork,
  projectOf,
  sinceChange,
  type Column
} from './work-story.js'

const MANY = 14
const FIRST_CARDS = 6
const LEGEND: readonly { tone: Tone; label: string }[] = [
  { tone: 'warn', label: 'Needs you' },
  { tone: 'bad', label: 'Failed' },
  { tone: 'working', label: 'Working' },
  { tone: 'wait', label: 'Waiting' },
  { tone: 'away', label: 'Last known, host away' },
  { tone: 'todo', label: 'Not started' }
]
const COLUMNS: readonly { key: Column; label: string; tone: Tone }[] = [
  { key: 'needs_you', label: 'Needs you', tone: 'warn' },
  { key: 'stuck', label: 'Stuck', tone: 'bad' },
  { key: 'waiting', label: 'Waiting', tone: 'wait' },
  { key: 'working', label: 'Working', tone: 'working' }
]

/** Work as a line: the dot is where it stands among the stages. */
function StageLine({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, select } = useConsole()
  const { project } = useView()
  const { tone, word } = leadState(data, entry)
  const stage = currentStage(data, entry)
  const last = Math.max(stage ?? 0, lastStage(data, entry) ?? STAGES.length - 1)
  const lead = leadOf(data, entry)
  const beside = tasksOf(data, entry).filter(
    (task) => ['working', 'waiting', 'needs_you'].includes(task.state) && !isInLine(data, task)
  ).length
  const placeOf = (index: number): string | undefined => {
    if (stage === undefined) {
      return undefined
    }
    return index < stage ? 'passed' : index === stage ? 'here' : index > last ? 'beyond' : undefined
  }
  return (
    <button
      type="button"
      className={`stage-line ${tone}`}
      onClick={() => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
    >
      <span className="stage-name">
        <strong>{entry.title}</strong>
        <small>
          {[
            project === '' && projectOf(data, entry),
            ownerLabel(data, lead.botId === undefined ? entry : lead)
          ]
            .filter(Boolean)
            .join(', ')}
        </small>
      </span>
      <span className="stage-track" aria-hidden="true">
        {STAGES.map((name, index) => (
          <i key={name} className={placeOf(index)}>
            {index === stage && (
              <>
                <Glyph tone={tone} size={16} />
                <em>
                  {formatSpan(sinceChange(lead))}
                  {beside > 1 && ` ×${beside}`}
                </em>
              </>
            )}
          </i>
        ))}
      </span>
      <span className="stage-state">
        <span>{word}</span>
        <small>
          <StageAndSpan entry={entry} />
        </small>
      </span>
    </button>
  )
}

export function BoardPage(): ReactNode {
  const { data, select } = useConsole()
  const { project } = useView()
  const work = openWork(data, project)
  const stages = countStages(data, work)
  const slowest = slowestStage(data, work)
  const isMany = work.length > MANY
  const isPressing = (entry: WorkEntry): boolean =>
    leadOf(data, entry).state === 'needs_you' || isWorthALook(data, entry)
  const first = isMany ? work.filter(isPressing) : work
  const rest = isMany ? work.filter((entry) => !isPressing(entry)) : []
  const leftOut = leftOutNotes(data)
  const line = (entry: WorkEntry): ReactNode => (
    <StageLine key={`${entry.machineId}/${entry.id}`} entry={entry} />
  )
  return (
    <>
      <PageHead
        title="Board"
        lede={flowLine(data, work)}
        end={
          <button type="button" className="button" onClick={() => select({ kind: 'new-issue' })}>
            <Icon name="plus" size={15} />
            New issue
          </button>
        }
      />
      <Loaded resource={data.work} what="the board">
        {() =>
          work.length === 0 ? (
            <Empty>
              {whyNoWork(data) ?? 'Nothing is on a bot’s list. New work appears here by itself.'}
            </Empty>
          ) : (
            <>
              <div className="stages">
                <div className="stage-head">
                  <span>{count(work.length, 'objective')}</span>
                  <span className="stage-track">
                    {stages.map(({ name, index, here, waiting }) => (
                      <span
                        key={name}
                        className={index === slowest?.index ? 'stage is-slowest' : 'stage'}
                      >
                        <strong>{name}</strong>
                        <small>
                          {here || 'Clear'}
                          {waiting > 0 && <span>, {waiting} waiting</span>}
                        </small>
                      </span>
                    ))}
                  </span>
                </div>
                {first.map(line)}
                {rest.length > 0 && (
                  <Fold label={`${rest.length} more on track`}>{rest.map(line)}</Fold>
                )}
              </div>
              {slowest !== undefined && (
                <Section title={`Waiting for ${slowest.name}`}>
                  <WorkRows
                    entries={work
                      .filter(
                        (entry) =>
                          leadOf(data, entry).state === 'waiting' &&
                          currentStage(data, entry) === slowest.index
                      )
                      .slice(0, 5)}
                  />
                </Section>
              )}
              {leftOut.length > 0 && (
                <p className="nothing-here">{leftOut.join(', ')}. Open Kairo there to see them.</p>
              )}
              <div className="legend padded">
                {LEGEND.map(({ tone, label }) => (
                  <span key={tone}>
                    <Glyph tone={tone} />
                    {label}
                  </span>
                ))}
              </div>
            </>
          )
        }
      </Loaded>
    </>
  )
}

export function StatusPage(): ReactNode {
  const { data } = useConsole()
  const { project } = useView()
  const work = openWork(data, project)
  const card = (entry: WorkEntry): ReactNode => (
    <WorkCard key={`${entry.machineId}/${entry.id}`} entry={entry} />
  )
  return (
    <>
      <PageHead title="By status" lede="What each objective is doing right now" />
      <Loaded resource={data.work} what="the board">
        {() => (
          <div className="lanes">
            {COLUMNS.map(({ key, label, tone }) => {
              const cards = work.filter((entry) => columnOf(data, entry) === key)
              return (
                <section key={key} aria-label={label}>
                  <h2>
                    <Glyph tone={tone} />
                    {label}
                    <span>{cards.length}</span>
                  </h2>
                  {cards.length === 0 ? (
                    <p className="muted">None.</p>
                  ) : (
                    cards.slice(0, FIRST_CARDS).map(card)
                  )}
                  {cards.length > FIRST_CARDS && (
                    <Fold label={`${cards.length - FIRST_CARDS} more`}>
                      {cards.slice(FIRST_CARDS).map(card)}
                    </Fold>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </Loaded>
    </>
  )
}
