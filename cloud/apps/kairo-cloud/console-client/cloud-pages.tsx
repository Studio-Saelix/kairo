import type { ReactNode } from 'react'
import {
  artifactLabel,
  countedHosts,
  deliveryKey,
  hostLabel,
  hostState,
  machineLabel,
  useConsole,
  type Artifact,
  type Bot,
  type Delivery,
  type Host,
  type Installation
} from './console-data.js'
import { State, type Tone } from './console-icons.js'
import {
  auditName,
  agentName,
  count,
  formatBytes,
  formatExact,
  formatUntil,
  formatWhen,
  platformName,
  readableKind
} from './console-text.js'
import { mention } from './entity-mention.js'
import { Empty, Loaded, Named, PageHead, RecordTable, Section } from './page-parts.js'
import { botWork } from './work-data.js'

const HOST_STATES: Record<ReturnType<typeof hostState>, { tone: Tone; word: string }> = {
  online: { tone: 'good', word: 'Online' },
  offline: { tone: 'away', word: 'Offline' },
  revoked: { tone: 'quiet', word: 'Revoked' }
}

export function HostState({ host }: { host: Host }): ReactNode {
  const { tone, word } = HOST_STATES[hostState(host)]
  return <State tone={tone}>{word}</State>
}

// The cloud holds a copy, so a bot on a host that went away reads as last known.
export function BotState({ bot }: { bot: Bot }): ReactNode {
  const { data } = useConsole()
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === bot.machineId)
  const work = botWork(data, bot.machineId, bot.botId)
  if (work !== null) {
    return <State tone={work.tone}>{work.word}</State>
  }
  if (host !== undefined && hostState(host) !== 'online') {
    return <State tone="away">{bot.paused ? 'Was paused' : 'Was active'}</State>
  }
  return bot.paused ? <State tone="quiet">Paused</State> : <State tone="good">Active</State>
}

// A host that can't be reached explains itself where it is named. One that is fine is only a name.
export function MachineName({ machineId }: { machineId: string }): ReactNode {
  const { data } = useConsole()
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  const name = machineLabel(data, machineId)
  return host === undefined || hostState(host) === 'online' ? (
    name
  ) : (
    <span {...mention({ kind: 'host', machineId })}>{name}</span>
  )
}

export function InstallationState({ installation }: { installation: Installation }): ReactNode {
  return installation.suspendedAt === null ? (
    <State tone="good">Connected</State>
  ) : (
    <State tone="bad">Suspended</State>
  )
}

export function DeliveryState({ delivery }: { delivery: Delivery }): ReactNode {
  return delivery.state === 'done' ? (
    <State tone="done">Done</State>
  ) : (
    <State tone="bad">Expired</State>
  )
}

export function Moment({ at, empty = 'Never' }: { at: string | null; empty?: string }): ReactNode {
  return at === null ? (
    <span className="quiet-text">{empty}</span>
  ) : (
    <time dateTime={at} title={formatExact(at)}>
      {formatWhen(at)}
    </time>
  )
}

export function hostAbout(host: Host): string {
  if (!host.runsWork) {
    return `${platformName(host.platform)}, only shows another host’s work`
  }
  return host.orcaVersion === null
    ? platformName(host.platform)
    : `${platformName(host.platform)}, Kairo ${host.orcaVersion}`
}

export function installationAbout(installation: Installation): string {
  const repositories = count(installation.repositories.length, 'repository', 'repositories')
  return installation.repositorySelection === 'all' ? 'GitHub, all repositories' : `GitHub, ${repositories}`
}

export function HostsPage(): ReactNode {
  const { data, select, selection } = useConsole()
  const bots = data.bots.body?.bots ?? []
  return (
    <>
      <PageHead title="Hosts" lede="The computers that run your bots." />
      <Loaded resource={data.hosts} what="hosts">
        {({ hosts, limit }) =>
          hosts.length === 0 ? (
            <Empty>No computer has joined yet.</Empty>
          ) : (
            <Section title={count(countedHosts(data)?.length ?? 0, 'host')} note={`Showing up to ${limit}`}>
              <RecordTable
                label="Hosts"
                rows={hosts}
                rowKey={(host) => host.machineId}
                onOpen={(host) => select({ kind: 'host', machineId: host.machineId })}
                isOpen={(host) => selection?.kind === 'host' && selection.machineId === host.machineId}
                columns={[
                  { label: 'Host', render: (host) => <Named name={hostLabel(host)} about={hostAbout(host)} /> },
                  { label: 'State', render: (host) => <HostState host={host} /> },
                  {
                    label: 'Bots',
                    wideOnly: true,
                    render: (host) => bots.filter((bot) => bot.machineId === host.machineId).length
                  },
                  { label: 'Last heard from', wideOnly: true, render: (host) => <Moment at={host.lastHeardAt} /> }
                ]}
              />
            </Section>
          )
        }
      </Loaded>
      <Section title="Add a computer">
        <ul className="rules">
          <li>
            <Named name="A computer you use" about="Sign in from Kairo on it." />
          </li>
          <li>
            <Named
              name="A server Kairo is connected to"
              about="In Kairo, open the connectors of a bot on that server and choose Sign in."
            />
          </li>
          <li>
            <Named
              name="Any other server"
              about={
                <>
                  Run <code>kairo auth login</code> on it.
                </>
              }
            />
          </li>
        </ul>
        <p className="fine-print">
          Each one joins only after you approve it with your authenticator code. Connecting two computers in Kairo
          doesn’t add either of them here.
        </p>
      </Section>
      <Loaded resource={data.bots} what="bots">
        {({ bots: all }) =>
          all.length === 0 ? null : (
            <Section title={count(all.length, 'bot')} note="Copied from each host when it last connected">
              <RecordTable
                label="Bots"
                rows={all}
                rowKey={(bot) => `${bot.machineId}/${bot.botId}`}
                onOpen={(bot) => select({ kind: 'bot', machineId: bot.machineId, botId: bot.botId })}
                isOpen={(bot) =>
                  selection?.kind === 'bot' &&
                  selection.machineId === bot.machineId &&
                  selection.botId === bot.botId
                }
                columns={[
                  {
                    label: 'Bot',
                    render: (bot) => (
                      <Named
                        name={bot.name}
                        about={
                          <>
                            {agentName(bot.agent)} on <MachineName machineId={bot.machineId} />
                          </>
                        }
                      />
                    )
                  },
                  { label: 'State', render: (bot) => <BotState bot={bot} /> },
                  {
                    label: 'Purpose',
                    wideOnly: true,
                    render: (bot) => <span className="clip">{bot.purpose}</span>
                  }
                ]}
              />
            </Section>
          )
        }
      </Loaded>
    </>
  )
}

export function ConnectorsPage(): ReactNode {
  const { data, select, selection } = useConsole()
  return (
    <>
      <PageHead title="Connectors" lede="Where events come from. GitHub is the only one today." />
      <Loaded resource={data.github} what="connectors">
        {({ installations, links }) => (
          <>
            <Section title="GitHub accounts and organizations">
              {installations.length === 0 ? (
                <Empty>The Kairo GitHub App is not installed anywhere yet.</Empty>
              ) : (
                <RecordTable
                  label="GitHub accounts and organizations"
                  rows={installations}
                  rowKey={(installation) => installation.installationId}
                  onOpen={(installation) =>
                    select({ kind: 'installation', installationId: installation.installationId })
                  }
                  isOpen={(installation) =>
                    selection?.kind === 'installation' &&
                    selection.installationId === installation.installationId
                  }
                  columns={[
                    {
                      label: 'Name',
                      render: (installation) => (
                        <Named name={installation.targetLogin} about={installationAbout(installation)} />
                      )
                    },
                    {
                      label: 'State',
                      render: (installation) => <InstallationState installation={installation} />
                    },
                    { label: 'Type', wideOnly: true, render: (installation) => installation.targetType }
                  ]}
                />
              )}
            </Section>
            <Section title="Linked GitHub sign-ins">
              {links.length === 0 ? (
                <Empty>No GitHub sign-in is linked to your account.</Empty>
              ) : (
                <RecordTable
                  label="Linked GitHub sign-ins"
                  rows={links}
                  rowKey={(link) => link.githubUserId}
                  columns={[
                    { label: 'Sign-in', render: (link) => <Named name={link.login} /> },
                    { label: 'Linked', render: (link) => <Moment at={link.linkedAt} /> }
                  ]}
                />
              )}
            </Section>
          </>
        )}
      </Loaded>
    </>
  )
}

export function DeliveriesPage(): ReactNode {
  const { data, select, selection } = useConsole()
  return (
    <>
      <PageHead title="Deliveries" lede="Events on their way to a host. What they contain is never shown here." />
      <Loaded resource={data.deliveries} what="deliveries">
        {({ machines, recent, limit }) => (
          <>
            <Section title="Waiting, by host">
              {machines.length === 0 ? (
                <Empty>Nothing has been sent to a host yet.</Empty>
              ) : (
                <RecordTable
                  label="Waiting deliveries by host"
                  rows={machines}
                  rowKey={(machine) => machine.machineId}
                  onOpen={(machine) => select({ kind: 'host', machineId: machine.machineId })}
                  isOpen={(machine) =>
                    selection?.kind === 'host' && selection.machineId === machine.machineId
                  }
                  columns={[
                    {
                      label: 'Host',
                      render: (machine) => <Named name={machineLabel(data, machine.machineId)} />
                    },
                    {
                      label: 'Waiting',
                      render: (machine) =>
                        machine.openCount === 0 ? (
                          <span className="quiet-text">None</span>
                        ) : (
                          <State tone="warn">{machine.openCount}</State>
                        )
                    },
                    {
                      label: 'Oldest',
                      wideOnly: true,
                      render: (machine) => <Moment at={machine.oldestOpenAt} empty="None" />
                    },
                    {
                      label: 'Expired in 24 h',
                      wideOnly: true,
                      render: (machine) => machine.expiredLast24h
                    }
                  ]}
                />
              )}
            </Section>
            <Section title="Settled lately" note={`Showing the latest ${limit}`}>
              {recent.length === 0 ? (
                <Empty>No event has been settled yet.</Empty>
              ) : (
                <RecordTable
                  label="Settled deliveries"
                  rows={recent}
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
                    { label: 'Settled', wideOnly: true, render: (delivery) => <Moment at={delivery.settledAt} /> }
                  ]}
                />
              )}
            </Section>
          </>
        )}
      </Loaded>
    </>
  )
}

function artifactType(artifact: Artifact): string {
  const type = artifact.sourceContentType.split(';')[0]?.split('/')[1] ?? artifact.sourceContentType
  return `${type.toUpperCase() === 'HTML' ? 'HTML' : readableKind(type)}, ${formatBytes(artifact.byteSize)}`
}

export function ArtifactsPage(): ReactNode {
  const { data, select, selection } = useConsole()
  const summary = data.artifacts.body?.summary
  return (
    <>
      <PageHead
        title="Artifacts"
        lede={
          summary === undefined
            ? 'Pages that anyone with the link can open.'
            : `${count(summary.count, 'page')}, ${formatBytes(summary.totalBytes)}. Anyone with a link can open its page.`
        }
      />
      <Loaded resource={data.artifacts} what="artifacts">
        {({ artifacts, limit }) =>
          artifacts.length === 0 ? (
            <Empty>Nothing has been shared yet.</Empty>
          ) : (
            <Section title="Shared pages" note={`Showing the latest ${limit}`}>
              <RecordTable
                label="Artifacts"
                rows={artifacts}
                rowKey={(artifact) => artifact.slug}
                onOpen={(artifact) => select({ kind: 'artifact', slug: artifact.slug })}
                isOpen={(artifact) => selection?.kind === 'artifact' && selection.slug === artifact.slug}
                columns={[
                  {
                    label: 'Page',
                    render: (artifact) => <Named name={artifactLabel(artifact)} about={artifactType(artifact)} />
                  },
                  { label: 'Expires', render: (artifact) => formatUntil(artifact.expiresAt) },
                  { label: 'Created', wideOnly: true, render: (artifact) => <Moment at={artifact.createdAt} /> }
                ]}
              />
            </Section>
          )
        }
      </Loaded>
    </>
  )
}

export function AuditPage(): ReactNode {
  const { data } = useConsole()
  return (
    <>
      <PageHead title="Audit" lede="What happened on your account, newest first. Entries show what and when, not the detail." />
      <Loaded resource={data.audit} what="the audit log">
        {({ events, limit }) =>
          events.length === 0 ? (
            <Empty>Nothing has been recorded yet.</Empty>
          ) : (
            <Section title="Entries" note={`Showing the latest ${limit}`}>
              <RecordTable
                label="Audit entries"
                rows={events.map((event, index) => ({ ...event, index }))}
                rowKey={(event) => `${event.createdAt}/${event.index}`}
                columns={[
                  {
                    label: 'What',
                    render: (event) => (
                      <Named
                        name={auditName(event.kind)}
                        about={event.machineId === null ? undefined : machineLabel(data, event.machineId)}
                      />
                    )
                  },
                  { label: 'Stored as', wideOnly: true, render: (event) => <code>{event.kind}</code> },
                  { label: 'When', render: (event) => <Moment at={event.createdAt} /> }
                ]}
              />
            </Section>
          )
        }
      </Loaded>
    </>
  )
}
