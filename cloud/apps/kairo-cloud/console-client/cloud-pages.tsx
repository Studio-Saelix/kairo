import type { ReactNode } from 'react'
import { MachineName, Moment, hostAbout, installationAbout } from './cloud-parts.js'
import {
  artifactLabel,
  deliveryKey,
  hostLabel,
  hostState,
  machineLabel,
  useConsole,
  type Artifact,
  type Delivery
} from './console-data.js'
import { Glyph, Icon, type Tone } from './console-icons.js'
import {
  auditName,
  count,
  formatBytes,
  formatClock,
  formatDay,
  formatExact,
  formatUntil,
  readableKind
} from './console-text.js'
import { Empty, Loaded, PageHead } from './page-parts.js'

const HOST_TONES: Readonly<Record<ReturnType<typeof hostState>, Tone>> = {
  online: 'good',
  offline: 'away',
  revoked: 'quiet'
}

function Record({
  tone,
  name,
  about,
  when,
  state,
  isBad = false,
  isOpen = false,
  onOpen
}: {
  tone: Tone
  name: ReactNode
  about: ReactNode
  when?: ReactNode
  state?: ReactNode
  isBad?: boolean
  isOpen?: boolean
  onOpen?: () => void
}): ReactNode {
  const cells = (
    <>
      <Glyph tone={tone} />
      <span>
        <strong>{name}</strong>
        <small>{about}</small>
      </span>
      <span className="muted wide-only">{when}</span>
      <span className={isBad ? 'is-bad' : undefined}>{state}</span>
    </>
  )
  return onOpen === undefined ? (
    <div className="row row-record">{cells}</div>
  ) : (
    <button type="button" className="row row-record" aria-pressed={isOpen} onClick={onOpen}>
      {cells}
    </button>
  )
}

export function HostsPage(): ReactNode {
  const { data, select, selection } = useConsole()
  return (
    <>
      <PageHead
        title="Hosts"
        lede="Machines that run your bots"
        end={
          <button type="button" className="button" onClick={() => select({ kind: 'add-computer' })}>
            <Icon name="plus" size={15} />
            Add a computer
          </button>
        }
      />
      <Loaded resource={data.hosts} what="hosts">
        {({ hosts }) =>
          hosts.length === 0 ? (
            <Empty>No computer has joined yet.</Empty>
          ) : (
            <div className="rows wide">
              {hosts.map((host) => (
                <Record
                  key={host.machineId}
                  tone={HOST_TONES[hostState(host)]}
                  name={hostLabel(host)}
                  about={hostAbout(host)}
                  when={
                    hostState(host) === 'offline' ? null : (
                      <Moment at={host.revokedAt ?? host.lastHeardAt} />
                    )
                  }
                  state={
                    hostState(host) === 'online'
                      ? 'Live'
                      : hostState(host) === 'offline' && host.lastHeardAt !== null
                        ? `Last heard ${formatClock(Date.parse(host.lastHeardAt))}`
                        : 'Revoked'
                  }
                  isOpen={selection?.kind === 'host' && selection.machineId === host.machineId}
                  onOpen={() => select({ kind: 'host', machineId: host.machineId })}
                />
              ))}
            </div>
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
      <PageHead title="Connectors" lede="Where events come from" />
      <Loaded resource={data.github} what="connectors">
        {({ installations, links }) =>
          installations.length === 0 && links.length === 0 ? (
            <Empty>The Kairo GitHub App is not installed anywhere yet.</Empty>
          ) : (
            <div className="rows wide">
              {installations
                .toSorted((a, b) => Number(a.suspendedAt !== null) - Number(b.suspendedAt !== null))
                .map((installation) => (
                  <Record
                    key={installation.installationId}
                    tone={installation.suspendedAt === null ? 'good' : 'bad'}
                    name={installation.targetLogin}
                    about={installationAbout(installation)}
                    state={installation.suspendedAt === null ? 'Connected' : 'Suspended'}
                    isBad={installation.suspendedAt !== null}
                    isOpen={
                      selection?.kind === 'installation' &&
                      selection.installationId === installation.installationId
                    }
                    onOpen={() =>
                      select({ kind: 'installation', installationId: installation.installationId })
                    }
                  />
                ))}
              {links.map((link) => (
                <Record
                  key={link.githubUserId}
                  tone="good"
                  name={link.login}
                  about="GitHub sign-in, linked to your account"
                  state="Linked"
                />
              ))}
            </div>
          )
        }
      </Loaded>
    </>
  )
}

/** What it is about: `sencho#421` for GitHub, and where it comes from for anything whose name is only an id. */
function subjectOf({ conversationKey }: Delivery): string {
  const [source = '', ...subject] = conversationKey.split(':')
  return source === 'github'
    ? (subject.join(':').split('/').at(-1) ?? 'GitHub')
    : `From ${readableKind(source)}`
}

export function DeliveriesPage(): ReactNode {
  const { data, select, selection } = useConsole()
  return (
    <>
      <PageHead title="Deliveries" lede="Events on their way to a host" />
      <Loaded resource={data.deliveries} what="deliveries">
        {({ machines, recent }) => {
          const waiting = machines.filter((machine) => machine.openCount > 0)
          return waiting.length === 0 && recent.length === 0 ? (
            <Empty>Nothing has been sent to a host yet.</Empty>
          ) : (
            <div className="rows wide">
              {waiting.map((machine) => (
                <Record
                  key={machine.machineId}
                  tone="wait"
                  name={`${count(machine.openCount, 'event')} for ${machineLabel(data, machine.machineId)}`}
                  about={
                    machine.expiredLast24h === 0
                      ? 'Kept until it is back'
                      : `Kept until it is back, ${machine.expiredLast24h} expired in 24 h`
                  }
                  when={<Moment at={machine.oldestOpenAt} />}
                  state="Waiting"
                  isOpen={selection?.kind === 'host' && selection.machineId === machine.machineId}
                  onOpen={() => select({ kind: 'host', machineId: machine.machineId })}
                />
              ))}
              {recent.map((delivery) => (
                <Record
                  key={deliveryKey(delivery)}
                  tone={delivery.state === 'done' ? 'good' : 'bad'}
                  name={subjectOf(delivery)}
                  about={
                    <>
                      {readableKind(delivery.kind)}, to{' '}
                      <MachineName machineId={delivery.machineId} />
                    </>
                  }
                  when={<Moment at={delivery.settledAt} />}
                  state={delivery.state === 'done' ? 'Done' : 'Expired'}
                  isBad={delivery.state !== 'done'}
                  isOpen={selection?.kind === 'delivery' && selection.key === deliveryKey(delivery)}
                  onOpen={() => select({ kind: 'delivery', key: deliveryKey(delivery) })}
                />
              ))}
            </div>
          )
        }}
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
  return (
    <>
      <PageHead title="Artifacts" lede="Pages and files your agents published" />
      <Loaded resource={data.artifacts} what="artifacts">
        {({ artifacts }) =>
          artifacts.length === 0 ? (
            <Empty>Nothing has been shared yet.</Empty>
          ) : (
            <div className="rows wide">
              {artifacts.map((artifact) => (
                <Record
                  key={artifact.slug}
                  tone="good"
                  name={artifactLabel(artifact)}
                  about={artifactType(artifact)}
                  when={<Moment at={artifact.createdAt} />}
                  state={formatUntil(artifact.expiresAt)}
                  isOpen={selection?.kind === 'artifact' && selection.slug === artifact.slug}
                  onOpen={() => select({ kind: 'artifact', slug: artifact.slug })}
                />
              ))}
            </div>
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
      <PageHead title="Audit" lede="What happened, and when" />
      <Loaded resource={data.audit} what="the audit log">
        {({ events }) =>
          events.length === 0 ? (
            <Empty>Nothing has been recorded yet.</Empty>
          ) : (
            <div className="rows wide">
              {events.map((event, index) => (
                <Record
                  key={`${event.createdAt}/${index}`}
                  tone={
                    /refused|rejected|failed|locked|expired/.test(event.kind)
                      ? 'bad'
                      : /revoked|suspended/.test(event.kind)
                        ? 'wait'
                        : 'good'
                  }
                  name={auditName(event.kind)}
                  about={[
                    event.kind,
                    event.machineId !== null && machineLabel(data, event.machineId)
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  when={
                    <time dateTime={event.createdAt} title={formatExact(event.createdAt)}>
                      {formatDay(Date.parse(event.createdAt))}
                    </time>
                  }
                />
              ))}
            </div>
          )
        }
      </Loaded>
    </>
  )
}
