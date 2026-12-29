import type { ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { useView } from './console-view.js'
import { LifeFigures } from './overview-page.js'
import { NotReported, PageHead, Section, Segmented } from './page-parts.js'
import { botsOf } from './work-data.js'
import { STAGES } from './work-stages.js'

// Kairo counts all of this on each computer, for its own Stats & Usage. None of it is sent here yet,
// so every figure and chart keeps its place, empty, and each page says so once.
const TOKENS = [
  { label: 'Cache read', color: 'c1' },
  { label: 'New input', color: 'c2' },
  { label: 'Output', color: 'c3' },
  { label: 'Cache write', color: 'c4' }
] as const
const WEEKS = 17
const PERIODS = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' }
] as const
const FILTERS = [
  ['Provider', 'Every provider'],
  ['Host', 'All hosts'],
  ['Counts', 'Kairo worktrees only']
] as const

function Numbers({ labels }: { labels: readonly string[] }): ReactNode {
  return (
    <dl className="numbers">
      {labels.map((label) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>–</dd>
        </div>
      ))}
    </dl>
  )
}

function Shares({ labels }: { labels: readonly string[] }): ReactNode {
  return (
    <div className="shares">
      {labels.map((label) => (
        <div key={label} className="share">
          <span>{label}</span>
          <span className="meter" aria-hidden="true" />
          <span>–</span>
        </div>
      ))}
    </div>
  )
}

function Table({ heads, rows }: { heads: readonly string[]; rows: readonly string[] }): ReactNode {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {heads.map((head) => (
              <th key={head} scope="col">
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row}>
              {heads.map((head, index) => (
                <td key={head}>{index === 0 ? <strong>{row}</strong> : '–'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function InsightsPage(): ReactNode {
  const { project } = useView()
  return (
    <>
      <PageHead
        title="Insights"
        lede={
          project === ''
            ? 'Everything Stats & Usage shows in Kairo, across your hosts'
            : `Only ${project}`
        }
        end={<NotReported />}
      />
      {project === '' && <LifeFigures />}
      <Numbers labels={['Total tokens', 'Est. cost', 'Active days', 'Cache share']} />
      <div className="columns">
        <div>
          <Section title="Daily use">
            <div className="heat" aria-hidden="true">
              {Array.from({ length: WEEKS * 7 }, (_, index) => (
                <span key={index} className="h0" />
              ))}
            </div>
            <div className="axis">
              <span>{WEEKS} weeks ago</span>
              <span className="scale">
                Less
                <i className="h1" />
                <i className="h2" />
                <i className="h3" />
                <i className="h4" />
                More
              </span>
              <span>Today</span>
            </div>
          </Section>
        </div>
        <div className="well">
          <Section title="Token mix">
            <div className="mix" aria-hidden="true">
              <i />
            </div>
            <dl className="pairs">
              {TOKENS.map(({ label, color }) => (
                <div key={label}>
                  <dt>
                    <i className={`square ${color}`} />
                    {label}
                  </dt>
                  <dd>–</dd>
                </div>
              ))}
            </dl>
          </Section>
        </div>
      </div>
      <Section title="Providers">
        <Table
          heads={['Provider', 'Tokens', 'Est. cost', 'Sessions', 'Most used model']}
          rows={['Claude', 'Codex', 'OpenCode', 'Muse']}
        />
      </Section>
    </>
  )
}

export function ProvidersPage(): ReactNode {
  return (
    <>
      <PageHead
        title="Providers"
        lede="Work done in Kairo’s own worktrees"
        end={
          <>
            <NotReported />
            <Segmented label="Period" value="30" options={PERIODS} disabled />
          </>
        }
      />
      <div className="filters">
        {FILTERS.map(([label, only]) => (
          <label key={label}>
            {label}
            <select disabled>
              <option>{only}</option>
            </select>
          </label>
        ))}
      </div>
      <Numbers
        labels={[
          'Input',
          'Output',
          'Cache read',
          'Cache write',
          'Cache reuse',
          'Sessions',
          'Turns',
          'Est. cost'
        ]}
      />
      <Section title="Tokens by day">
        <div className="bars stacked" aria-hidden="true" />
        <div className="axis">
          <span>30 days ago</span>
          <span>Today</span>
        </div>
        <div className="legend">
          {TOKENS.map(({ label, color }) => (
            <span key={label}>
              <i className={`square ${color}`} />
              {label}
            </span>
          ))}
        </div>
      </Section>
      <div className="columns even">
        <div>
          <Section title="By model">
            <Shares labels={['Large model', 'Medium model', 'Small model']} />
          </Section>
        </div>
        <div className="well">
          <Section title="By project">
            <p className="muted">–</p>
          </Section>
        </div>
      </div>
      <Section title="Recent sessions">
        <Table
          heads={['Last active', 'Project', 'Branch', 'Model', 'Turns', 'Tokens', 'Length']}
          rows={[]}
        />
      </Section>
    </>
  )
}

export function DeliveryPage(): ReactNode {
  return (
    <>
      <PageHead
        title="Delivery"
        lede="How well the work gets through, not only how much of it there is"
        end={<NotReported />}
      />
      <Numbers
        labels={[
          'Objectives finished',
          'Usual time, start to release',
          'Passed QA first time',
          'Waited for you'
        ]}
      />
      <div className="columns even">
        <div>
          <Section title="Usual time in each stage">
            <Shares labels={STAGES} />
          </Section>
        </div>
        <div className="well">
          <Section title="Why work was tried again">
            <Shares labels={['Tests failed', 'Review findings', 'Host went away', 'Out of time']} />
          </Section>
        </div>
      </div>
      <Section title="Waited for you today">
        <Waits />
      </Section>
    </>
  )
}

function Waits(): ReactNode {
  const { data } = useConsole()
  return (
    <>
      <div className="waits">
        {botsOf(data)
          .slice(0, 6)
          .map(({ machineId, id, name }) => (
            <div key={`${machineId}/${id}`} className="wait-line">
              <span>{name}</span>
              <span className="wait-track" aria-hidden="true" />
              <small>–</small>
            </div>
          ))}
      </div>
      <div className="legend">
        <span>
          <i className="square t1" />
          Working
        </span>
        <span>
          <i className="square t2" />
          Waiting for you
        </span>
      </div>
    </>
  )
}

const LIMITS = [
  { provider: 'Claude', windows: ['5 hours', 'Week'] },
  { provider: 'Codex', windows: ['5 hours', 'Week'] },
  { provider: 'Grok', windows: ['Weekly credits'] }
] as const

export function LimitsPage(): ReactNode {
  return (
    <>
      <PageHead
        title="Plan limits"
        lede="How much of each plan is used, per account"
        end={<NotReported />}
      />
      {LIMITS.map(({ provider, windows }) => (
        <Section key={provider} title={provider}>
          <div className="limits">
            {windows.map((window) => (
              <div key={window}>
                <span>
                  <strong>{window}</strong>
                  <b>–</b>
                </span>
                <span className="meter" aria-hidden="true" />
              </div>
            ))}
          </div>
        </Section>
      ))}
    </>
  )
}
