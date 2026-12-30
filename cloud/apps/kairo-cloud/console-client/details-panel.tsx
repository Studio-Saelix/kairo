import { useEffect, useRef, type ReactNode } from 'react'
import { findAutomation } from './automation-data.js'
import { AutomationDetails } from './automations-page.js'
import { NewAutomation } from './automation-form.js'
import { BotLine } from './bot-line.js'
import { BotSettings } from './bot-settings.js'
import {
  DeliveryState,
  InstallationState,
  Moment,
  hostAbout,
  installationAbout
} from './cloud-parts.js'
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
import {
  agentName,
  count,
  formatBytes,
  formatUntil,
  platformName,
  readableKind
} from './console-text.js'
import { Fact, Facts } from './page-parts.js'
import { IssuePanel } from './issue-panel.js'
import { NewIssue } from './new-issue.js'
import { NewPull } from './new-pull.js'
import { PullPanel } from './pull-panel.js'
import { findWork, openIn, shortKey, toolOf } from './work-data.js'
import { StepUpForm } from './step-up-form.js'

function rulePlaces(trigger: Trigger): string {
  const places = Array.isArray(trigger.rule.in)
    ? trigger.rule.in.filter((place): place is string => typeof place === 'string')
    : []
  const people = typeof trigger.rule.fromCount === 'number' ? trigger.rule.fromCount : 0
  const where =
    places.length === 0 ? 'Anywhere' : places.map((place) => place.split('/').at(-1)).join(', ')
  return people === 0 ? where : `${where}, from ${count(people, 'person', 'people')}`
}

function HostDetails({
  host,
  bots,
  triggers
}: {
  host: Host
  bots: Bot[]
  triggers: Trigger[]
}): ReactNode {
  const { data } = useConsole()
  const queue = data.deliveries.body?.machines.find((entry) => entry.machineId === host.machineId)
  const tools =
    data.work.body?.hosts.find((entry) => entry.machineId === host.machineId)?.tools ?? null
  return (
    <>
      <Facts>
        <Fact label="System">{platformName(host.platform)}</Fact>
        {host.orcaVersion !== null && <Fact label="Kairo version">{host.orcaVersion}</Fact>}
        {tools !== null && (
          <Fact label="Project tools">{tools.map(({ name }) => name).join(', ') || 'None'}</Fact>
        )}
        {host.ownerName !== null && <Fact label="Owner">{host.ownerName}</Fact>}
        <Fact label="Last asked">
          <Moment at={host.lastHeardAt} />
        </Fact>
        <Fact label="Last seen">
          <Moment at={host.lastSeenAt} />
        </Fact>
        {queue !== undefined && (
          <>
            <Fact label="Open deliveries">{queue.openCount}</Fact>
            {queue.expiredLast24h > 0 && (
              <Fact label="Expired in 24 h">{queue.expiredLast24h}</Fact>
            )}
          </>
        )}
        {host.revokedAt !== null && (
          <Fact label="Revoked">
            <Moment at={host.revokedAt} />
          </Fact>
        )}
      </Facts>
      {triggers.length > 0 && (
        <section>
          <h3>Event rules</h3>
          <Facts>
            {triggers.map((trigger) => (
              <Fact key={trigger.triggerId} label={readableKind(trigger.event)}>
                {rulePlaces(trigger)}
              </Fact>
            ))}
          </Facts>
        </section>
      )}
      {bots.length > 0 && (
        <section>
          <h3>Bots</h3>
          {bots.map((bot) => (
            <BotLine key={bot.botId} machineId={bot.machineId} botId={bot.botId} />
          ))}
        </section>
      )}
      {(bots.length > 0 || triggers.length > 0) && (
        <p className="muted note">
          Bots and rules are copied from the host when it last connected.
        </p>
      )}
      {hostState(host) !== 'revoked' && (
        <StepUpForm
          label="Revoke machine"
          warning={`${hostLabel(host)} is signed out of Kairo Cloud and loses its connection at once. Signing in on it again brings it back.`}
          url={`/admin/api/machines/${encodeURIComponent(host.machineId)}/revoke`}
          done="Machine revoked."
        />
      )}
    </>
  )
}

function AddComputer(): ReactNode {
  return (
    <>
      <ul className="rules">
        <li>
          <strong>A computer you use</strong>
          <small>Sign in from Kairo on it.</small>
        </li>
        <li>
          <strong>A server Kairo is connected to</strong>
          <small>In Kairo, open the connectors of a bot on that server and choose Sign in.</small>
        </li>
        <li>
          <strong>Any other server</strong>
          <small>
            Run <code>kairo auth login</code> on it.
          </small>
        </li>
      </ul>
      <p className="muted note">
        Each one joins only after you approve it with your authenticator code. Connecting two
        computers in Kairo doesn’t add either of them here.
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
      <p className="muted note">
        GitHub decides which repositories Kairo sees, and whether it is suspended.
      </p>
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
      <p className="muted note">
        What the event contains and what the host answered are never shown here.
      </p>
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
        {artifact.originalFileName !== null && (
          <Fact label="File">{artifact.originalFileName}</Fact>
        )}
      </Facts>
      <p className="muted note">Anyone with the link can open this page.</p>
      <StepUpForm
        label="Delete artifact"
        warning="Its public page stops working and its stored files are removed. This can’t be undone."
        url={`/admin/api/artifacts/${encodeURIComponent(artifact.slug)}/delete`}
        done="Artifact deleted."
        onDone={() => select(null)}
      />
    </>
  )
}

type Opened = Readonly<{ title: string; about: string; body: ReactNode }>

function useOpened(selection: Selection): Opened | null {
  const { data } = useConsole()
  switch (selection.kind) {
    // These have pages of their own.
    case 'work':
    case 'bot':
      return null
    case 'automation': {
      const entry = findAutomation(data, selection.machineId, selection.id)
      return entry === undefined
        ? null
        : { title: entry.title, about: '', body: <AutomationDetails entry={entry} /> }
    }
    case 'new-automation':
      return {
        title: 'New automation',
        about: 'Something a bot does by itself, on a schedule.',
        body: <NewAutomation />
      }
    case 'pull': {
      const entry = findWork(data, selection.machineId, selection.workId)
      const pr = entry?.pullRequests?.find(({ url }) => url === selection.url)
      return entry === undefined || pr === undefined
        ? null
        : {
            title: pr.title ?? pr.ref,
            about: pr.ref,
            body: <PullPanel entry={entry} url={pr.url} />
          }
    }
    case 'new-pull': {
      const entry = findWork(data, selection.machineId, selection.workId)
      return entry === undefined
        ? null
        : {
            title: 'New pull request',
            about: `For ${entry.title}`,
            body: <NewPull entry={entry} />
          }
    }
    case 'issue': {
      const entry = findWork(data, selection.machineId, selection.workId)
      const issue = entry?.issue
      return entry === undefined || issue === undefined
        ? null
        : {
            title: issue.title ?? shortKey(issue.key),
            about: `Issue ${openIn(toolOf(issue)).replace('Open ', '')}`,
            body: <IssuePanel entry={entry} issue={issue} />
          }
    }
    case 'new-issue':
      return {
        title: 'New issue',
        about: 'In any project tool that one of your computers is signed in to.',
        body: <NewIssue />
      }
    case 'bot-settings': {
      const bot = data.bots.body?.bots.find(
        (entry) => entry.machineId === selection.machineId && entry.botId === selection.botId
      )
      return bot === undefined
        ? null
        : {
            title: bot.name,
            about: `${agentName(bot.agent)} on ${machineLabel(data, bot.machineId)}`,
            body: <BotSettings bot={bot} />
          }
    }
    case 'add-computer':
      return { title: 'Add a computer', about: 'Three ways to connect one.', body: <AddComputer /> }
    case 'host': {
      const host = data.hosts.body?.hosts.find((entry) => entry.machineId === selection.machineId)
      if (host === undefined) {
        return null
      }
      const bots = data.bots.body?.bots.filter((bot) => bot.machineId === host.machineId) ?? []
      const triggers =
        data.bots.body?.triggers.filter((entry) => entry.machineId === host.machineId) ?? []
      return {
        title: hostLabel(host),
        about: hostAbout(host),
        body: <HostDetails host={host} bots={bots} triggers={triggers} />
      }
    }
    case 'installation': {
      const installation = data.github.body?.installations.find(
        (entry) => entry.installationId === selection.installationId
      )
      return installation === undefined
        ? null
        : {
            title: installation.targetLogin,
            about: installationAbout(installation),
            body: <InstallationDetails installation={installation} />
          }
    }
    case 'delivery': {
      const delivery = data.deliveries.body?.recent.find(
        (entry) => deliveryKey(entry) === selection.key
      )
      return delivery === undefined
        ? null
        : {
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
            title: artifactLabel(artifact),
            about: artifact.originalFileName ?? artifact.sourceContentType,
            body: <ArtifactDetails artifact={artifact} />
          }
    }
  }
}

export function DetailsPanel({ selection }: { selection: Selection }): ReactNode {
  const opened = useOpened(selection)
  const heading = useRef<HTMLHeadingElement>(null)
  const identity = JSON.stringify(selection)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [identity])
  return (
    <div className="details" key={identity}>
      <h2 ref={heading} tabIndex={-1}>
        {opened?.title ?? 'No longer listed'}
      </h2>
      {opened?.about !== '' && (
        <p className="muted">
          {opened?.about ?? 'It was removed, or it is older than what this page shows.'}
        </p>
      )}
      {opened?.body}
    </div>
  )
}
