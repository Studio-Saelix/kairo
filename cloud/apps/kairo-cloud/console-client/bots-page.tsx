import { useState, type ReactNode } from 'react'
import { useAction } from './action-parts.js'
import { automationsOf, startsOn } from './automation-data.js'
import { MachineName } from './cloud-parts.js'
import { whyNoActions } from './console-actions.js'
import { machineLabel, useConsole } from './console-data.js'
import { Icon, State } from './console-icons.js'
import type { Target } from './console-routes.js'
import { agentName, formatClock } from './console-text.js'
import { useView } from './console-view.js'
import { UpNext } from './overview-page.js'
import { Empty, Fold, Loaded, NotReported, PageHead, Section } from './page-parts.js'
import { Monogram } from './pictures.js'
import {
  botsOf,
  hostWord,
  isBotPaused,
  isWork,
  openWorkOf,
  whyNoWork,
  type BotView
} from './work-data.js'
import { Helpers, Story, WorkRows } from './work-parts.js'
import { projectOf, topOf } from './work-story.js'

const FIRST_WORK = 6

const agentOf = ({ bot }: BotView): string =>
  bot === undefined ? 'An agent' : agentName(bot.agent)

function Workers({ view }: { view: BotView }): ReactNode {
  const { data } = useConsole()
  const [isOpen, setOpen] = useState(true)
  const entries = openWorkOf(data, view.machineId, view.id).filter(
    (entry) => entry.state === 'working'
  )
  const workers = entries.flatMap((entry) => entry.steps ?? [])
  if (workers.length === 0) {
    return null
  }
  return (
    <div className="workers">
      <button
        type="button"
        className="fold"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        {workers.length} {workers.length === 1 ? 'worker' : 'workers'}
        <Icon name="chevron" size={13} />
      </button>
      {isOpen && entries.map((entry) => <Helpers key={entry.id} entry={entry} />)}
    </div>
  )
}

function BotRow({ view }: { view: BotView }): ReactNode {
  const { data, select } = useConsole()
  const { machineId, id, name, tone, word } = view
  const work = openWorkOf(data, machineId, id)
  const { isFresh, reportedAt } = hostWord(data, machineId)
  return (
    <div className="table-group">
      <button
        type="button"
        className="table-row for-bots"
        onClick={() => select({ kind: 'bot', machineId, botId: id })}
      >
        <span className="bot-name">
          <Monogram name={name} />
          <span>
            <strong>{name}</strong>
            <small>
              {agentOf(view)} on <MachineName machineId={machineId} />
            </small>
          </span>
        </span>
        <span>
          <State tone={tone}>
            {word}
            {!isFresh && reportedAt !== null && `, ${formatClock(Date.parse(reportedAt))}`}
          </State>
        </span>
        <span className="cell">{work[0]?.title ?? 'Nothing right now'}</span>
        <span className="cell number">{work.length}</span>
        <span className="cell number" title="Not reported yet">
          –
        </span>
      </button>
      <Workers view={view} />
    </div>
  )
}

export function BotsPage(): ReactNode {
  const { data } = useConsole()
  const { project } = useView()
  const bots = botsOf(data).filter(
    ({ machineId, id }) =>
      project === '' ||
      openWorkOf(data, machineId, id).some(
        (entry) => projectOf(data, topOf(data, entry)) === project
      )
  )
  const idle = bots.filter(({ tone }) => tone === 'quiet')
  const active = bots.filter(({ tone }) => tone !== 'quiet')
  const countOf = (tone: string): number => bots.filter((bot) => bot.tone === tone).length
  const row = (view: BotView): ReactNode => (
    <BotRow key={`${view.machineId}/${view.id}`} view={view} />
  )
  return (
    <>
      <PageHead
        title="Bots"
        lede={`${countOf('working')} working, ${countOf('warn')} with a question, ${idle.length} idle`}
      />
      <Loaded resource={data.bots} what="bots">
        {() =>
          bots.length === 0 ? (
            <Empty>{whyNoWork(data) ?? 'No bot works on this right now.'}</Empty>
          ) : (
            <div className="table bot-table">
              <div className="table-head for-bots">
                <span>Bot</span>
                <span>State</span>
                <span>On</span>
                <span className="number">Open</span>
                <span className="number">Time today</span>
              </div>
              {active.map(row)}
              {idle.length > 0 && active.length === 0 && idle.map(row)}
              {idle.length > 0 && active.length > 0 && (
                <Fold label={`${idle.length} idle`}>{idle.map(row)}</Fold>
              )}
            </div>
          )
        }
      </Loaded>
      {project === '' && (
        <Section title="Runs today" note={<NotReported />}>
          <div className="runs-today" aria-hidden="true" />
          <div className="axis">
            {['00', '06', '12', '18', '24'].map((hour) => (
              <span key={hour}>{hour}</span>
            ))}
          </div>
          <div className="legend">
            <span>
              <i />
              Done
            </span>
            <span>
              <i className="failed" />
              Failed
            </span>
            <span>
              <i className="plain" />
              Planned
            </span>
          </div>
        </Section>
      )}
    </>
  )
}

function BotButtons({ view }: { view: BotView }): ReactNode {
  const { data, select, openChat } = useConsole()
  const { machineId, id, name, bot } = view
  const { act, isBusy, problem } = useAction(machineId)
  const canChange = bot !== undefined && whyNoActions(data, machineId) === null
  const isPaused = bot !== undefined && isBotPaused(data, bot)
  return (
    <span className="head-actions" title={problem ?? undefined}>
      <State tone={view.tone}>{view.word}</State>
      <button
        type="button"
        className="button phone-only"
        onClick={() => openChat({ machineId, id })}
      >
        <Icon name="chat" size={15} />
        Message
      </button>
      {canChange && (
        <>
          <button
            type="button"
            className="button"
            disabled={isBusy}
            onClick={() =>
              void act(
                { do: 'bot.pause', botId: id, paused: !isPaused },
                { done: isPaused ? `${name} is back on.` : `${name} is paused.` }
              )
            }
          >
            <Icon name={isPaused ? 'play' : 'pause'} size={15} />
            {isPaused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            className="button"
            onClick={() => select({ kind: 'bot-settings', machineId, botId: id })}
          >
            <Icon name="account" size={15} />
            Settings
          </button>
        </>
      )}
    </span>
  )
}

function WorksWith({ view }: { view: BotView }): ReactNode {
  const { data, select } = useConsole()
  const work = (data.work.body?.records ?? [])
    .filter(isWork)
    .filter((entry) => entry.machineId === view.machineId)
  const from = work
    .filter((entry) => entry.botId === view.id)
    .flatMap((entry) => entry.handedBy ?? [])
  const others = botsOf(data).filter((bot) => bot.machineId === view.machineId)
  const to = work
    .filter((entry) => entry.handedBy === view.name)
    .flatMap((entry) => others.find((bot) => bot.id === entry.botId)?.name ?? [])
  const names = (list: readonly string[]): ReactNode =>
    list.length === 0
      ? 'You'
      : [...new Set(list)].map((name, index) => {
          const bot = others.find((other) => other.name === name)
          return (
            <span key={name}>
              {index > 0 && ', '}
              {bot === undefined ? (
                name
              ) : (
                <button
                  type="button"
                  className="inline-link"
                  onClick={() => select({ kind: 'bot', machineId: bot.machineId, botId: bot.id })}
                >
                  {name}
                </button>
              )}
            </span>
          )
        })
  return (
    <dl className="pairs">
      <div>
        <dt>Gets work from</dt>
        <dd>{names(from)}</dd>
      </div>
      <div>
        <dt>Hands over to</dt>
        <dd>{names(to)}</dd>
      </div>
      <div>
        <dt>Runs on</dt>
        <dd>
          {agentOf(view)}, <MachineName machineId={view.machineId} />
        </dd>
      </div>
    </dl>
  )
}

function BotAutomations({ view }: { view: BotView }): ReactNode {
  const { data, select } = useConsole()
  const automations = automationsOf(data).filter(
    (entry) => entry.machineId === view.machineId && entry.botId === view.id
  )
  return automations.length === 0 ? (
    <p className="muted">None yet.</p>
  ) : (
    <div className="rows">
      {automations.map((entry) => (
        <button
          key={entry.id}
          type="button"
          className="row row-pair"
          onClick={() => select({ kind: 'automation', machineId: entry.machineId, id: entry.id })}
        >
          <span>
            <strong>{entry.title}</strong>
            <small>{startsOn(data, entry)}</small>
          </span>
          <small>{entry.state === 'on' ? 'On' : 'Paused'}</small>
        </button>
      ))}
    </div>
  )
}

function WhereTodayWent(): ReactNode {
  return (
    <>
      <div className="ticks" aria-hidden="true">
        {Array.from({ length: 60 }, (_, index) => (
          <i key={index} />
        ))}
      </div>
      <dl className="tick-key">
        {['Working', 'Waiting for you', 'Waiting for others', 'Idle'].map((label, index) => (
          <div key={label}>
            <dt>
              <i className={`square t${index + 1}`} />
              {label}
            </dt>
            <dd>–</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

function BotSections({ view }: { view: BotView }): ReactNode {
  const { data, go } = useConsole()
  const { machineId, id, name, bot } = view
  const [first, ...others] = openWorkOf(data, machineId, id)
  const { isFresh, reportedAt } = hostWord(data, machineId)
  const planned = automationsOf(data).filter(
    (entry) =>
      entry.machineId === machineId &&
      entry.botId === id &&
      entry.state === 'on' &&
      entry.nextRunAt !== undefined
  )
  const tops = [...new Set(others.map((entry) => topOf(data, entry)))].slice(0, FIRST_WORK)
  return (
    <>
      <PageHead
        title={name}
        lede={bot?.purpose || `${agentOf(view)} on ${machineLabel(data, machineId)}`}
        end={<BotButtons view={view} />}
      />
      <dl className="numbers with-days">
        {['Runs today', 'Time today', 'Tokens today'].map((label) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd title="Not reported yet">–</dd>
          </div>
        ))}
        <div className="is-wide">
          <dt>Runs, last 14 days</dt>
          <dd className="days" title="Not reported yet">
            {Array.from({ length: 14 }, (_, index) => (
              <i key={index} />
            ))}
          </dd>
        </div>
      </dl>
      <div className="columns">
        <div>
          <Section title={isFresh || reportedAt === null ? 'Now' : 'Last heard'}>
            {first === undefined ? (
              <p className="lead">Nothing right now.</p>
            ) : (
              <>
                <p className="lead">
                  <Story entry={first} />
                </p>
                <WorkRows entries={[topOf(data, first)]} />
              </>
            )}
          </Section>
          <Section title="Where today went" note={<NotReported />}>
            <WhereTodayWent />
          </Section>
          <Section
            title="Also on its list"
            note={
              <button type="button" className="link" onClick={() => go('/admin/board')}>
                Open the Board
              </button>
            }
          >
            {tops.length === 0 ? (
              <p className="muted">Nothing else.</p>
            ) : (
              <WorkRows entries={tops} />
            )}
          </Section>
        </div>
        <div className="well">
          <Section title="Works with">
            <WorksWith view={view} />
          </Section>
          <Section title="Up next">
            <UpNext entries={planned} />
          </Section>
          <Section title="Automations">
            <BotAutomations view={view} />
          </Section>
        </div>
      </div>
    </>
  )
}

export function BotPage({ target }: { target: Target | null }): ReactNode {
  const { data } = useConsole()
  const view = botsOf(data).find(
    (bot) => bot.machineId === target?.machineId && bot.id === target.id
  )
  return (
    <Loaded resource={data.bots} what="this bot">
      {() =>
        view === undefined ? (
          <>
            <PageHead title="No longer listed" />
            <Empty>It was removed in Kairo, or its host was revoked.</Empty>
          </>
        ) : (
          <BotSections view={view} />
        )
      }
    </Loaded>
  )
}
