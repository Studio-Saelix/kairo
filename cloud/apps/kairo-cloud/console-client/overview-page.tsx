import type { ReactNode } from 'react'
import { DeliveryState, HostState, MachineName, Moment, hostAbout } from './cloud-pages.js'
import {
  deliveryKey,
  hostLabel,
  hostState,
  useConsole,
  type ConsoleData,
  type Delivery
} from './console-data.js'
import { Glyph, State } from './console-icons.js'
import { count, formatExact, formatWhen, readableKind } from './console-text.js'
import { Empty, Loaded, Named, PageHead, RecordTable, Section } from './page-parts.js'
import { noticesFrom } from './overview-notices.js'
import { isClosed, ownerLabel, topLevelWork, whyNoWork } from './work-data.js'
import { WorkState, WorkTime } from './work-parts.js'

function headline(data: ConsoleData): string {
  const asking = topLevelWork(data).filter((entry) => entry.state === 'needs_you').length
  if (asking > 0) {
    return `${count(asking, 'bot question waits', 'bot questions wait')} for you`
  }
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
  const open = topLevelWork(data).filter((entry) => !isClosed(entry))
  const reports = (data.work.body?.hosts.length ?? 0) > 0
  const inState = (state: string): number => open.filter((entry) => entry.state === state).length
  const waiting = machines?.reduce((sum, machine) => sum + machine.openCount, 0)
  const expired = machines?.reduce((sum, machine) => sum + machine.expiredLast24h, 0)
  const unread = <span className="unread">–</span>
  const noWork = data.work.body === null ? 'Not read yet' : 'No host reports it yet'
  return (
    <dl className="figures">
      <Figure label="Need you" value={reports ? inState('needs_you') : unread}>
        {reports ? `of ${open.length} open` : noWork}
      </Figure>
      <Figure label="At work" value={reports ? inState('working') : unread}>
        {reports ? `${inState('waiting')} waiting` : noWork}
      </Figure>
      <Figure label="Hosts online" value={hosts === undefined ? unread : hosts.filter((host) => host.online).length}>
        {hosts === undefined ? 'Not read yet' : `of ${hosts.length}`}
      </Figure>
      <Figure label="Events waiting" value={waiting ?? unread}>
        {expired === undefined ? 'Not read yet' : `${expired} expired in 24 h`}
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
  const moving = topLevelWork(data).filter((entry) => !isClosed(entry) && entry.state !== 'needs_you')
  const allRead = [data.work, data.hosts, data.deliveries, data.github, data.artifacts].every((entry) => entry.body !== null)
  const anyFailed = [data.work, data.hosts, data.deliveries, data.github, data.artifacts].some((entry) => entry.failed)
  const lastSettled = data.deliveries.body?.recent[0]?.settledAt
  return (
    <>
      <PageHead
        title={headline(data)}
        lede={
          lastSettled == null
            ? 'Your bots’ work, your hosts and their events.'
            : `The last event was settled ${formatWhen(lastSettled).toLowerCase()}.`
        }
      />
      <Figures data={data} />
      <div className="columns">
        <div>
          <Section
            title="In progress"
            note={
              <button type="button" className="link" onClick={() => go('/admin/board')}>
                Open the board
              </button>
            }
          >
            <Loaded resource={data.work} what="the work">
              {() =>
                moving.length === 0 ? (
                  <Empty>{whyNoWork(data) ?? 'Nothing is moving right now.'}</Empty>
                ) : (
                  <RecordTable
                    label="In progress"
                    rows={moving.slice(0, 6)}
                    rowKey={(entry) => `${entry.machineId}/${entry.id}`}
                    onOpen={(entry) => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
                    isOpen={(entry) =>
                      selection?.kind === 'work' &&
                      selection.machineId === entry.machineId &&
                      selection.id === entry.id
                    }
                    columns={[
                      {
                        label: 'Work',
                        render: (entry) => <Named name={entry.title} about={ownerLabel(data, entry)} />
                      },
                      { label: 'State', render: (entry) => <WorkState entry={entry} /> },
                      { label: 'Changed', wideOnly: true, render: (entry) => <WorkTime entry={entry} /> }
                    ]}
                  />
                )
              }
            </Loaded>
          </Section>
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
                        label: 'Last heard from',
                        wideOnly: true,
                        render: (host) => <Moment at={host.lastHeardAt} />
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
