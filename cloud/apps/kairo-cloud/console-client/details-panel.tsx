import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  BotState,
  DeliveryState,
  HostState,
  InstallationState,
  Moment,
  hostAbout,
  installationAbout
} from './cloud-pages.js'
import {
  artifactLabel,
  deliveryKey,
  hostLabel,
  hostState,
  machineLabel,
  useConsole,
  type Artifact,
  type Bot,
  type Delivery,
  type Host,
  type Installation,
  type Selection,
  type Trigger
} from './console-data.js'
import { Icon } from './console-icons.js'
import { agentName, count, formatBytes, formatUntil, platformName, readableKind } from './console-text.js'
import { submitStepUpAction } from './step-up-action.js'

function Facts({ children }: { children: ReactNode }): ReactNode {
  return <dl className="facts">{children}</dl>
}

function Fact({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function StepUpAction({
  label,
  warning,
  url,
  done,
  onDone
}: {
  label: string
  warning: string
  url: string
  done: string
  onDone?: () => void
}): ReactNode {
  const { viewer, refresh, announce } = useConsole()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (asking) input.current?.focus()
  }, [asking])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setProblem(null)
    const result = await submitStepUpAction({
      url,
      csrfToken: viewer.csrfToken,
      totp: input.current?.value ?? ''
    })
    setBusy(false)
    if (!result.ok) {
      setProblem(result.message)
      input.current?.focus()
      input.current?.select()
      return
    }
    setAsking(false)
    announce(done)
    onDone?.()
    void refresh()
  }

  if (!asking) {
    return (
      <button type="button" className="button danger-text" onClick={() => setAsking(true)}>
        {label}
      </button>
    )
  }
  return (
    <form className="step-up" onSubmit={(event) => void submit(event)} aria-busy={busy}>
      <p>{warning}</p>
      <label>
        Authenticator code
        <input
          ref={input}
          name="totp"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          aria-invalid={problem !== null}
        />
      </label>
      {problem !== null && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="buttons">
        <button type="submit" className="button danger" disabled={busy}>
          {busy ? 'One moment' : label}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => {
            setAsking(false)
            setProblem(null)
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

function rulePlaces(trigger: Trigger): string {
  const places = Array.isArray(trigger.rule.in)
    ? trigger.rule.in.filter((place): place is string => typeof place === 'string')
    : []
  const people = typeof trigger.rule.fromCount === 'number' ? trigger.rule.fromCount : 0
  const where = places.length === 0 ? 'Anywhere' : places.join(', ')
  return people === 0 ? where : `${where}, from ${count(people, 'person', 'people')}`
}

function HostDetails({ host, bots, triggers }: { host: Host; bots: Bot[]; triggers: Trigger[] }): ReactNode {
  const { data, select } = useConsole()
  const queue = data.deliveries.body?.machines.find((entry) => entry.machineId === host.machineId)
  return (
    <>
      <Facts>
        <Fact label="State">
          <HostState host={host} />
        </Fact>
        <Fact label="System">{platformName(host.platform)}</Fact>
        {host.orcaVersion !== null && <Fact label="Kairo version">{host.orcaVersion}</Fact>}
        {host.ownerName !== null && <Fact label="Owner">{host.ownerName}</Fact>}
        <Fact label="Last asked for work">
          <Moment at={host.lastPollAt} />
        </Fact>
        <Fact label="Last seen">
          <Moment at={host.lastSeenAt} />
        </Fact>
        {queue !== undefined && (
          <>
            <Fact label="Events waiting">{queue.openCount}</Fact>
            <Fact label="Expired in 24 h">{queue.expiredLast24h}</Fact>
          </>
        )}
        {host.revokedAt !== null && (
          <Fact label="Revoked">
            <Moment at={host.revokedAt} />
          </Fact>
        )}
        <Fact label="Machine id">
          <code>{host.machineId}</code>
        </Fact>
      </Facts>
      {bots.length > 0 && (
        <section>
          <h3>{count(bots.length, 'bot')}</h3>
          <ul className="links">
            {bots.map((bot) => (
              <li key={bot.botId}>
                <button
                  type="button"
                  onClick={() => select({ kind: 'bot', machineId: bot.machineId, botId: bot.botId })}
                >
                  <span>{bot.name}</span>
                  <BotState bot={bot} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {triggers.length > 0 && (
        <section>
          <h3>{count(triggers.length, 'event rule')}</h3>
          <ul className="rules">
            {triggers.map((trigger) => (
              <li key={trigger.triggerId}>
                <strong>{readableKind(trigger.event)}</strong>
                <small>
                  {readableKind(trigger.source)}. {rulePlaces(trigger)}.
                </small>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(bots.length > 0 || triggers.length > 0) && (
        <p className="fine-print">Bots and rules are copied from the host when it last connected.</p>
      )}
      {hostState(host) !== 'revoked' && (
        <StepUpAction
          label="Revoke machine"
          warning={`${hostLabel(host)} loses its keys and can’t connect again until someone signs in on it.`}
          url={`/admin/api/machines/${encodeURIComponent(host.machineId)}/revoke`}
          done="Machine revoked."
        />
      )}
    </>
  )
}

function BotDetails({ bot }: { bot: Bot }): ReactNode {
  const { data, select } = useConsole()
  return (
    <>
      {bot.purpose !== null && bot.purpose.length > 0 && <p className="lead">{bot.purpose}</p>}
      <Facts>
        <Fact label="State">
          <BotState bot={bot} />
        </Fact>
        <Fact label="Runs on">
          <button
            type="button"
            className="link"
            onClick={() => select({ kind: 'host', machineId: bot.machineId })}
          >
            {machineLabel(data, bot.machineId)}
          </button>
        </Fact>
        <Fact label="Agent">{agentName(bot.agent)}</Fact>
        {bot.handle !== null && <Fact label="Handle">{bot.handle}</Fact>}
        <Fact label="Members">{bot.memberCount}</Fact>
        <Fact label="Shared with">{bot.shareCount}</Fact>
        <Fact label="Workspaces">{bot.workspaceCount}</Fact>
      </Facts>
      <p className="fine-print">
        This is a copy from the host. Pausing and editing a bot stay in the Kairo desktop app.
      </p>
    </>
  )
}

function InstallationDetails({ installation }: { installation: Installation }): ReactNode {
  return (
    <>
      <Facts>
        <Fact label="State">
          <InstallationState installation={installation} />
        </Fact>
        <Fact label="Type">{installation.targetType}</Fact>
        {installation.suspendedAt !== null && (
          <Fact label="Suspended">
            <Moment at={installation.suspendedAt} />
          </Fact>
        )}
      </Facts>
      {installation.repositories.length > 0 && (
        <section>
          <h3>{count(installation.repositories.length, 'repository', 'repositories')}</h3>
          <ul className="rules">
            {installation.repositories.map((repository) => (
              <li key={repository}>{repository}</li>
            ))}
          </ul>
        </section>
      )}
      <p className="fine-print">GitHub decides which repositories Kairo sees, and whether it is suspended.</p>
    </>
  )
}

function DeliveryDetails({ delivery }: { delivery: Delivery }): ReactNode {
  const { data, select } = useConsole()
  return (
    <>
      <Facts>
        <Fact label="Result">
          <DeliveryState delivery={delivery} />
        </Fact>
        <Fact label="Host">
          <button
            type="button"
            className="link"
            onClick={() => select({ kind: 'host', machineId: delivery.machineId })}
          >
            {machineLabel(data, delivery.machineId)}
          </button>
        </Fact>
        <Fact label="Queued">
          <Moment at={delivery.createdAt} />
        </Fact>
        <Fact label="Settled">
          <Moment at={delivery.settledAt} />
        </Fact>
        <Fact label="Size">{formatBytes(delivery.payloadBytes)}</Fact>
        <Fact label="Conversation">
          <code>{delivery.conversationKey}</code>
        </Fact>
      </Facts>
      <p className="fine-print">What the event contains and what the host answered are never shown here.</p>
    </>
  )
}

function ArtifactDetails({ artifact }: { artifact: Artifact }): ReactNode {
  const { select } = useConsole()
  return (
    <>
      <a className="button" href={artifact.publicUrl} target="_blank" rel="noopener noreferrer">
        <Icon name="open" size={16} />
        Open the page
      </a>
      <Facts>
        <Fact label="Expires">{formatUntil(artifact.expiresAt)}</Fact>
        <Fact label="Created">
          <Moment at={artifact.createdAt} />
        </Fact>
        <Fact label="Changed">
          <Moment at={artifact.updatedAt} />
        </Fact>
        <Fact label="Version">{artifact.currentVersion}</Fact>
        <Fact label="Size">{formatBytes(artifact.byteSize)}</Fact>
        <Fact label="Type">{artifact.sourceContentType}</Fact>
        {artifact.originalFileName !== null && <Fact label="File">{artifact.originalFileName}</Fact>}
      </Facts>
      <p className="fine-print">Anyone with the link can open this page.</p>
      <StepUpAction
        label="Delete artifact"
        warning="Its public page stops working and its stored files are removed. This can’t be undone."
        url={`/admin/api/artifacts/${encodeURIComponent(artifact.slug)}/delete`}
        done="Artifact deleted."
        onDone={() => select(null)}
      />
    </>
  )
}

type Opened = Readonly<{ kind: string; title: string; about: string; body: ReactNode }>

function useOpened(selection: Selection): Opened | null {
  const { data } = useConsole()
  switch (selection.kind) {
    case 'host': {
      const host = data.hosts.body?.hosts.find((entry) => entry.machineId === selection.machineId)
      if (host === undefined) return null
      const bots = data.bots.body?.bots.filter((bot) => bot.machineId === host.machineId) ?? []
      const triggers = data.bots.body?.triggers.filter((entry) => entry.machineId === host.machineId) ?? []
      return {
        kind: 'Host',
        title: hostLabel(host),
        about: hostAbout(host),
        body: <HostDetails host={host} bots={bots} triggers={triggers} />
      }
    }
    case 'bot': {
      const bot = data.bots.body?.bots.find(
        (entry) => entry.machineId === selection.machineId && entry.botId === selection.botId
      )
      return bot === undefined
        ? null
        : {
            kind: 'Bot',
            title: bot.name,
            about: `${agentName(bot.agent)} on ${machineLabel(data, bot.machineId)}`,
            body: <BotDetails bot={bot} />
          }
    }
    case 'installation': {
      const installation = data.github.body?.installations.find(
        (entry) => entry.installationId === selection.installationId
      )
      return installation === undefined
        ? null
        : {
            kind: 'Connector',
            title: installation.targetLogin,
            about: installationAbout(installation),
            body: <InstallationDetails installation={installation} />
          }
    }
    case 'delivery': {
      const delivery = data.deliveries.body?.recent.find((entry) => deliveryKey(entry) === selection.key)
      return delivery === undefined
        ? null
        : {
            kind: 'Delivery',
            title: readableKind(delivery.kind),
            about: machineLabel(data, delivery.machineId),
            body: <DeliveryDetails delivery={delivery} />
          }
    }
    case 'artifact': {
      const artifact = data.artifacts.body?.artifacts.find((entry) => entry.slug === selection.slug)
      return artifact === undefined
        ? null
        : {
            kind: 'Artifact',
            title: artifactLabel(artifact),
            about: artifact.originalFileName ?? artifact.sourceContentType,
            body: <ArtifactDetails artifact={artifact} />
          }
    }
  }
}

export function DetailsPanel({ selection }: { selection: Selection }): ReactNode {
  const { select } = useConsole()
  const opened = useOpened(selection)
  const heading = useRef<HTMLHeadingElement>(null)
  const identity = JSON.stringify(selection)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [identity])
  return (
    <div className="details-inner pane">
      <div className="details-bar">
        <span>{opened?.kind ?? 'Details'}</span>
        <button type="button" className="icon-button" aria-label="Close details" onClick={() => select(null)}>
          <Icon name="close" />
        </button>
      </div>
      <div className="details-body" key={identity}>
        <header>
          <h2 ref={heading} tabIndex={-1}>
            {opened?.title ?? 'No longer listed'}
          </h2>
          <p>{opened?.about ?? 'It was removed, or it is older than what this page shows.'}</p>
        </header>
        {opened?.body}
      </div>
    </div>
  )
}
