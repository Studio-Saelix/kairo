import type { ReactNode } from 'react'
import { DeliveryState, HostState, MachineName, Moment, hostAbout } from './cloud-pages.js'
import {
  artifactLabel,
  deliveryKey,
  hostLabel,
  hostState,
  useConsole,
  type ConsoleData,
  type Delivery,
  type Selection
} from './console-data.js'
import { Glyph, State, type Tone } from './console-icons.js'
import { count, formatBytes, formatExact, formatUntil, formatWhen, readableKind } from './console-text.js'
import { Empty, Loaded, Named, PageHead, RecordTable, Section } from './page-parts.js'

const EXPIRY_NOTICE_MS = 3 * 24 * 60 * 60 * 1000
const SLOW_DELIVERY_MS = 10 * 60 * 1000

type Notice = Readonly<{
  key: string
  tone: Tone
  title: string
  detail: string
  selection?: Selection
}>

function noticesFrom(data: ConsoleData): Notice[] {
  const notices: Notice[] = []
  const now = Date.now()
  const backlog = data.deliveries.body?.machines ?? []
  for (const host of data.hosts.body?.hosts ?? []) {
    if (hostState(host) === 'revoked') {
      continue
    }
    const queue = backlog.find((entry) => entry.machineId === host.machineId)
    const waiting = queue?.openCount ?? 0
    const selection: Selection = { kind: 'host', machineId: host.machineId }
    if (hostState(host) === 'offline') {
      const last = host.lastPollAt === null ? 'It has not asked for work yet.' : `Last heard from ${formatWhen(host.lastPollAt).toLowerCase()}.`
      notices.push({
        key: `offline/${host.machineId}`,
        tone: 'away',
        title: `${hostLabel(host)} can’t be reached`,
        detail: waiting === 0 ? last : `${last} ${count(waiting, 'event waits', 'events wait')} for it.`,
        selection
      })
    } else if (queue?.oldestOpenAt && now - Date.parse(queue.oldestOpenAt) > SLOW_DELIVERY_MS) {
      notices.push({
        key: `slow/${host.machineId}`,
        tone: 'warn',
        title: `${count(waiting, 'event waits', 'events wait')} on ${hostLabel(host)}`,
        detail: `The oldest came ${formatWhen(queue.oldestOpenAt).toLowerCase()}.`,
        selection
      })
    }
    if (queue !== undefined && queue.expiredLast24h > 0) {
      notices.push({
        key: `expired/${host.machineId}`,
        tone: 'bad',
        title: `${count(queue.expiredLast24h, 'event')} expired on ${hostLabel(host)}`,
        detail: 'In the last 24 hours, before the host took them.',
        selection
      })
    }
  }
  for (const installation of data.github.body?.installations ?? []) {
    if (installation.suspendedAt === null) {
      continue
    }
    notices.push({
      key: `suspended/${installation.installationId}`,
      tone: 'bad',
      title: `GitHub suspended ${installation.targetLogin}`,
      detail: 'Its events no longer arrive. Lift the suspension on GitHub.',
      selection: { kind: 'installation', installationId: installation.installationId }
    })
  }
  for (const artifact of data.artifacts.body?.artifacts ?? []) {
    const left = Date.parse(artifact.expiresAt) - now
    if (left <= 0 || left > EXPIRY_NOTICE_MS) {
      continue
    }
    notices.push({
      key: `expires/${artifact.slug}`,
      tone: 'warn',
      title: `“${artifactLabel(artifact)}” expires soon`,
      detail: `${formatUntil(artifact.expiresAt)}, its page stops working.`,
      selection: { kind: 'artifact', slug: artifact.slug }
    })
  }
  return notices
}

function headline(data: ConsoleData): string {
  const hosts = data.hosts.body?.hosts.filter((host) => hostState(host) !== 'revoked')
  if (hosts === undefined) {
    return 'Overview'
  }
  if (hosts.length === 0) {
    return 'No computer is connected yet'
  }
  const away = hosts.filter((host) => hostState(host) === 'offline').length
  if (away === 0) {
    return hosts.length === 1 ? 'Your host is online' : `All ${hosts.length} hosts are online`
  }
  if (away === hosts.length) {
    return hosts.length === 1 ? 'Your host can’t be reached' : 'No host can be reached'
  }
  return `${away} of ${hosts.length} hosts can’t be reached`
}

function Figure({ label, value, children }: { label: string; value: ReactNode; children: ReactNode }): ReactNode {
  return (
    <div className="figure">
      <dt>{label}</dt>
      <dd>
        <span className="figure-value">{value}</span>
        <small>{children}</small>
      </dd>
    </div>
  )
}

function Figures({ data }: { data: ConsoleData }): ReactNode {
  const hosts = data.hosts.body?.hosts.filter((host) => hostState(host) !== 'revoked')
  const machines = data.deliveries.body?.machines
  const bots = data.bots.body?.bots
  const artifacts = data.artifacts.body?.summary
  const unread = <span className="unread">–</span>
  const waiting = machines?.reduce((sum, machine) => sum + machine.openCount, 0)
  const expired = machines?.reduce((sum, machine) => sum + machine.expiredLast24h, 0)
  const paused = bots?.filter((bot) => bot.paused).length
  return (
    <dl className="figures">
      <Figure label="Hosts online" value={hosts === undefined ? unread : hosts.filter((host) => host.online).length}>
        {hosts === undefined ? 'Not read yet' : `of ${hosts.length}`}
      </Figure>
      <Figure label="Bots" value={bots?.length ?? unread}>
        {paused === undefined ? 'Not read yet' : paused === 0 ? 'None paused' : `${paused} paused`}
      </Figure>
      <Figure label="Events waiting" value={waiting ?? unread}>
        {expired === undefined ? 'Not read yet' : `${expired} expired in 24 h`}
      </Figure>
      <Figure label="Artifacts" value={artifacts?.count ?? unread}>
        {artifacts === undefined ? 'Not read yet' : formatBytes(artifacts.totalBytes)}
      </Figure>
    </dl>
  )
}

function DeliveryStrip({ recent }: { recent: readonly Delivery[] }): ReactNode {
  const expired = recent.filter((delivery) => delivery.state !== 'done').length
  return (
    <div
      className="strip"
      role="img"
      aria-label={`${count(recent.length, 'settled event')}, ${expired} expired, oldest first`}
    >
      {recent.toReversed().map((delivery) => (
        <i
          key={deliveryKey(delivery)}
          className={delivery.state === 'done' ? undefined : 'expired'}
          title={`${readableKind(delivery.kind)}, ${delivery.state}, ${formatExact(delivery.settledAt ?? delivery.createdAt)}`}
        />
      ))}
    </div>
  )
}

export function OverviewPage(): ReactNode {
  const { data, go, select, selection, viewer } = useConsole()
  const notices = noticesFrom(data)
  const allRead = [data.hosts, data.deliveries, data.github, data.artifacts].every((entry) => entry.body !== null)
  const anyFailed = [data.hosts, data.deliveries, data.github, data.artifacts].some((entry) => entry.failed)
  const lastSettled = data.deliveries.body?.recent[0]?.settledAt
  return (
    <>
      <PageHead
        title={headline(data)}
        lede={
          lastSettled == null
            ? 'Your hosts, their events and what you share.'
            : `The last event was settled ${formatWhen(lastSettled).toLowerCase()}.`
        }
      />
      <Figures data={data} />
      <div className="columns">
        <div>
          <Section
            title="Hosts"
            note={
              <button type="button" className="link" onClick={() => go('/admin/hosts')}>
                Open all
              </button>
            }
          >
            <Loaded resource={data.hosts} what="hosts">
              {({ hosts: all }) => {
                const hosts = all.filter((host) => hostState(host) !== 'revoked')
                return hosts.length === 0 ? (
                  <Empty>Sign in from Kairo on a computer to add it.</Empty>
                ) : (
                  <RecordTable
                    label="Hosts"
                    rows={hosts.slice(0, 6)}
                    rowKey={(host) => host.machineId}
                    onOpen={(host) => select({ kind: 'host', machineId: host.machineId })}
                    isOpen={(host) => selection?.kind === 'host' && selection.machineId === host.machineId}
                    columns={[
                      { label: 'Host', render: (host) => <Named name={hostLabel(host)} about={hostAbout(host)} /> },
                      { label: 'State', render: (host) => <HostState host={host} /> },
                      {
                        label: 'Last asked for work',
                        wideOnly: true,
                        render: (host) => <Moment at={host.lastPollAt} />
                      }
                    ]}
                  />
                )
              }}
            </Loaded>
          </Section>
          <Section
            title="Settled events"
            note={
              <button type="button" className="link" onClick={() => go('/admin/deliveries')}>
                Open all
              </button>
            }
          >
            <Loaded resource={data.deliveries} what="deliveries">
              {({ recent }) =>
                recent.length === 0 ? (
                  <Empty>No event has been settled yet.</Empty>
                ) : (
                  <>
                    <DeliveryStrip recent={recent} />
                    <RecordTable
                      label="Settled events"
                      rows={recent.slice(0, 5)}
                      rowKey={deliveryKey}
                      onOpen={(delivery) => select({ kind: 'delivery', key: deliveryKey(delivery) })}
                      isOpen={(delivery) =>
                        selection?.kind === 'delivery' && selection.key === deliveryKey(delivery)
                      }
                      columns={[
                        {
                          label: 'Event',
                          render: (delivery) => (
                            <Named
                              name={readableKind(delivery.kind)}
                              about={<MachineName machineId={delivery.machineId} />}
                            />
                          )
                        },
                        { label: 'Result', render: (delivery) => <DeliveryState delivery={delivery} /> },
                        {
                          label: 'Settled',
                          wideOnly: true,
                          render: (delivery) => <Moment at={delivery.settledAt} />
                        }
                      ]}
                    />
                  </>
                )
              }
            </Loaded>
          </Section>
        </div>
        <div className="well">
          <Section title="Worth a look">
            {notices.length > 0 ? (
              <ul className="notices">
                {notices.map((notice) => (
                  <li key={notice.key}>
                    <button type="button" onClick={() => select(notice.selection ?? null)}>
                      <Glyph tone={notice.tone} />
                      <Named name={notice.title} about={notice.detail} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>
                {allRead ? 'Nothing needs you right now.' : anyFailed ? 'Some of this could not be read.' : 'Reading…'}
              </Empty>
            )}
          </Section>
          {viewer.operator && (
            <Section title="This server" note="Operators only">
              <Loaded resource={data.readiness} what="the server state">
                {({ readiness, expectedMigration }) =>
                  readiness.ready ? (
                    <p className="line">
                      <State tone="good">Ready</State>
                      <small>Database at version {readiness.current}</small>
                    </p>
                  ) : (
                    <div className="line">
                      <State tone="bad">Not ready</State>
                      <small>
                        {readableKind(readiness.reason)}. Database at version {readiness.current ?? 'unknown'}, this
                        build expects {expectedMigration}.
                        {readiness.missing !== undefined &&
                          readiness.missing.length > 0 &&
                          ` Missing tables: ${readiness.missing.join(', ')}.`}
                      </small>
                    </div>
                  )
                }
              </Loaded>
            </Section>
          )}
          <Section
            title="Audit"
            note={
              <button type="button" className="link" onClick={() => go('/admin/audit')}>
                Open all
              </button>
            }
          >
            <Loaded resource={data.audit} what="the audit log">
              {({ events }) =>
                events.length === 0 ? (
                  <Empty>Nothing has been recorded yet.</Empty>
                ) : (
                  <ul className="plain-list">
                    {events.slice(0, 6).map((event, index) => (
                      <li key={`${event.createdAt}/${index}`}>
                        <span>{readableKind(event.kind)}</span>
                        <Moment at={event.createdAt} />
                      </li>
                    ))}
                  </ul>
                )
              }
            </Loaded>
          </Section>
        </div>
      </div>
    </>
  )
}
