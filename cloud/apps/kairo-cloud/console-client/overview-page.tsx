import type { ReactNode } from 'react'
import { automationKind, automationOwner, automationsOf, nextRun } from './automation-data.js'
import { MachineName } from './cloud-parts.js'
import {
  countedHosts,
  hostLabel,
  useConsole,
  type AutomationEntry,
  type WorkEntry
} from './console-data.js'
import { Glyph, State, WarningSign, type Tone } from './console-icons.js'
import { targetPath } from './console-routes.js'
import { count, formatClock, formatSpan, spelled } from './console-text.js'
import { useView } from './console-view.js'
import { updatesOf } from './inbox-updates.js'
import { Empty, Fold, Loaded, PageHead, Section } from './page-parts.js'
import {
  AnswerTrack,
  Answers,
  questionKey,
  questionText,
  questionTitle,
  sentAnswer
} from './question-answers.js'
import { botsOf, hostWord, ownerLabel, whyNoWork } from './work-data.js'
import { WorkRows } from './work-parts.js'
import { STAGES, countStages, flowLine } from './work-stages.js'
import {
  isWorthALook,
  leadOf,
  openWork,
  projectOf,
  projectsOf,
  questionsOf,
  sinceChange
} from './work-story.js'

const FIRST_NOTICES = 5

const FIGURES = [
  { label: 'Agents spawned', className: 'dots', parts: 34 },
  { label: 'Agent time', className: 'split-bar', parts: 1 },
  { label: 'PRs created', className: 'pr-marks', parts: 6 }
] as const

/** Kairo's own three totals. Its computers count them, and don't send them here yet. */
export function LifeFigures(): ReactNode {
  return (
    <div className="figures">
      {FIGURES.map(({ label, className, parts }) => (
        <div key={label} className="figure">
          <h2>{label}</h2>
          <p className="figure-value">–</p>
          <div className={className} aria-hidden="true">
            {Array.from({ length: parts }, (_, index) => (
              <i key={index} />
            ))}
          </div>
          <small>Not reported yet</small>
        </div>
      ))}
    </div>
  )
}

function Projects({ work }: { work: readonly WorkEntry[] }): ReactNode {
  const { data } = useConsole()
  const { project, setProject } = useView()
  const names = projectsOf(data)
  if (names.length === 0) {
    return <Empty>A project shows up here once a bot works on one of its Miotsu issues.</Empty>
  }
  return (
    <div className="projects">
      <div className="project-row project-head" aria-hidden="true">
        <span>Project</span>
        <span className="spread">
          {STAGES.map((stage) => (
            <i key={stage}>{stage}</i>
          ))}
        </span>
        <span>For you</span>
        <span>Held up</span>
      </div>
      {names.map((name) => {
        const entries = work.filter((entry) => projectOf(data, entry) === name)
        const stages = countStages(data, entries)
        const asking = questionsOf(data, name).length
        const held = entries.filter(
          (entry) =>
            ['failed', 'waiting'].includes(leadOf(data, entry).state) ||
            !hostWord(data, entry.machineId).isFresh
        ).length
        return (
          <button
            key={name}
            type="button"
            className="project-row"
            aria-pressed={project === name}
            onClick={() => setProject(project === name ? '' : name)}
          >
            <span>
              <strong>{name}</strong>
              <small>{entries.length} active</small>
            </span>
            <span
              className="spread"
              role="img"
              aria-label={
                stages
                  .filter(({ here }) => here > 0)
                  .map(({ here, name: stage }) => `${here} in ${stage}`)
                  .join(', ') || 'No stage known'
              }
            >
              {stages.map(({ name: stage, here, waiting }) => (
                <i
                  key={stage}
                  className={
                    [here > 0 && 'on', waiting > 0 && 'needs'].filter(Boolean).join(' ') ||
                    undefined
                  }
                  aria-hidden="true"
                >
                  {here > 0 && here}
                </i>
              ))}
            </span>
            <span className={asking > 0 ? 'is-warn' : 'muted'}>
              {asking > 0 && <Glyph tone="warn" />}
              {asking}
              <span className="phone-label"> for you</span>
            </span>
            <span className={held > 0 ? undefined : 'muted'}>
              {held}
              <span className="phone-label"> held up</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

function QuestionCard({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, go } = useConsole()
  const { answers } = useView()
  const words = answers[questionKey(entry)]
  const isAnswered = words !== undefined || sentAnswer(data, entry) !== undefined
  const about = [
    projectOf(data, entry),
    ownerLabel(data, entry),
    `${formatSpan(sinceChange(entry))} ago`
  ]
  const text = questionText(entry)
  return (
    <li>
      <strong>{questionTitle(entry)}</strong>
      <p>
        {about.filter(Boolean).join(', ')}. {text}
      </p>
      {isAnswered ? (
        <AnswerTrack entry={entry} words={words} />
      ) : (
        <Answers
          entry={entry}
          onDetails={() =>
            go(targetPath('/admin/inbox', { machineId: entry.machineId, id: entry.id }))
          }
        />
      )}
    </li>
  )
}

function Questions({ asking }: { asking: readonly WorkEntry[] }): ReactNode {
  return (
    <section className="question-cards">
      <h2>
        <WarningSign />
        {asking.length} {asking.length === 1 ? 'needs' : 'need'} your answer
      </h2>
      <ul>
        {asking.map((entry) => (
          <QuestionCard key={questionKey(entry)} entry={entry} />
        ))}
      </ul>
    </section>
  )
}

/** What starts by itself next, soonest first. */
export function UpNext({ entries }: { entries: readonly AutomationEntry[] }): ReactNode {
  const { data, select } = useConsole()
  if (entries.length === 0) {
    return <p className="muted">Nothing is planned.</p>
  }
  return (
    <div className="rows">
      {entries.map((entry) => {
        const { day, clock } = nextRun(entry.nextRunAt ?? 0)
        return (
          <button
            key={`${entry.machineId}/${entry.id}`}
            type="button"
            className="row row-next"
            onClick={() => select({ kind: 'automation', machineId: entry.machineId, id: entry.id })}
          >
            <time>{day === 'Today' ? clock : `${day}, ${clock}`}</time>
            <span>
              <strong>{entry.title}</strong>
              <small>
                {automationOwner(data, entry)}, {automationKind(entry)}
              </small>
            </span>
          </button>
        )
      })}
    </div>
  )
}

function usePlanned(): AutomationEntry[] {
  const { data } = useConsole()
  const { project } = useView()
  return automationsOf(data, project).filter(
    (entry) => entry.state === 'on' && entry.nextRunAt !== undefined
  )
}

function Hosts(): ReactNode {
  const { data, select } = useConsole()
  const bots = botsOf(data)
  return (
    <div className="rows">
      {(countedHosts(data) ?? []).map((host) => {
        const about = [
          count(bots.filter((bot) => bot.machineId === host.machineId).length, 'bot'),
          host.orcaVersion === null ? undefined : `Kairo ${host.orcaVersion}`
        ]
        return (
          <button
            key={host.machineId}
            type="button"
            className="row row-pair"
            onClick={() => select({ kind: 'host', machineId: host.machineId })}
          >
            <span>
              <strong>{hostLabel(host)}</strong>
              <small>{about.filter(Boolean).join(', ')}</small>
            </span>
            {host.online ? (
              <State tone="good">Live</State>
            ) : (
              <State tone="away">
                {host.lastHeardAt === null
                  ? 'Not heard from yet'
                  : `Last heard ${formatClock(Date.parse(host.lastHeardAt))}`}
              </State>
            )}
          </button>
        )
      })}
    </div>
  )
}

function SinceLastLook(): ReactNode {
  const { data } = useConsole()
  const { lookedAt } = useView()
  const updates = updatesOf(data).filter((update) => update.at > lookedAt)
  const failed = updates.filter(({ tone }) => tone === 'bad').length
  const handed = openWork(data, '').filter(
    (entry) => entry.handedBy !== undefined && entry.createdAt > lookedAt
  ).length
  const held = (data.deliveries.body?.machines ?? []).filter((machine) => machine.openCount > 0)
  const rows: { label: ReactNode; words: string; tone: Tone }[] = [
    {
      label: 'Finished',
      words: String(updates.filter(({ tone }) => tone === 'done').length),
      tone: 'good'
    },
    { label: 'Handed over', words: `${handed} between bots`, tone: 'good' },
    { label: 'Failed', words: String(failed), tone: failed > 0 ? 'bad' : 'quiet' },
    ...held.map((machine) => ({
      label: (
        <>
          Held for <MachineName machineId={machine.machineId} />
        </>
      ),
      words: count(machine.openCount, 'event'),
      tone: 'quiet' as const
    }))
  ]
  return (
    <section className="changes">
      <h2>
        Since you last looked <small>From {formatClock(lookedAt)}</small>
      </h2>
      <dl>
        {rows.map(({ label, words, tone }, index) => (
          <div key={index}>
            <dt>{label}</dt>
            <dd>
              <i className={tone} />
              {words}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function OverviewPage(): ReactNode {
  const { data, go } = useConsole()
  const { project, setProject, isSnoozed, answers } = useView()
  const work = openWork(data, project)
  const asking = questionsOf(data, project).filter(
    (entry) => !isSnoozed(`${entry.machineId}/${entry.id}`)
  )
  const waiting = asking.filter(
    (entry) => answers[questionKey(entry)] === undefined && sentAnswer(data, entry) === undefined
  ).length
  const notable = work.filter((entry) => isWorthALook(data, entry))
  const planned = usePlanned()
  return (
    <>
      <PageHead
        title={
          waiting === 0
            ? 'Nothing waits for you'
            : `${spelled(waiting)} ${waiting === 1 ? 'decision waits' : 'decisions wait'} for you`
        }
        lede={flowLine(data, work)}
      />
      <LifeFigures />
      <Loaded resource={data.work} what="the work">
        {() => (
          <div className="columns">
            <div>
              <Section
                title="Projects"
                note={
                  <button
                    type="button"
                    className="link"
                    onClick={() => (project === '' ? go('/admin/board') : setProject(''))}
                  >
                    {project === '' ? 'Open the Board' : 'Show all'}
                  </button>
                }
              >
                <Projects work={openWork(data, '')} />
              </Section>
              <Section
                title="Worth a look"
                note={
                  work.length > 0 && (
                    <small>
                      {work.length - notable.length - asking.length} of {work.length} on track
                    </small>
                  )
                }
              >
                {notable.length === 0 ? (
                  <p className="muted">{whyNoWork(data) ?? 'Nothing is held up.'}</p>
                ) : (
                  <WorkRows entries={notable.slice(0, FIRST_NOTICES)} />
                )}
                {notable.length > FIRST_NOTICES && (
                  <Fold label={`${notable.length - FIRST_NOTICES} more`}>
                    <WorkRows entries={notable.slice(FIRST_NOTICES)} />
                  </Fold>
                )}
              </Section>
            </div>
            <div className="well">
              {asking.length > 0 && <Questions asking={asking} />}
              <Section
                title="Up next"
                note={
                  <button type="button" className="link" onClick={() => go('/admin/next')}>
                    Open all
                  </button>
                }
              >
                <UpNext entries={planned.slice(0, 3)} />
              </Section>
              <Section
                title="Hosts"
                note={
                  <button type="button" className="link" onClick={() => go('/admin/hosts')}>
                    Open all
                  </button>
                }
              >
                <Hosts />
              </Section>
            </div>
          </div>
        )}
      </Loaded>
      {project === '' && (
        <div className="inset">
          <SinceLastLook />
        </div>
      )}
    </>
  )
}

export function UpNextPage(): ReactNode {
  const planned = usePlanned()
  return (
    <>
      <PageHead title="Up next" lede="What starts by itself, and what it waits for" />
      <div className="wide padded">
        <UpNext entries={planned} />
      </div>
    </>
  )
}
