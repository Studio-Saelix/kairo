import type { Readiness } from '../db/readiness.js'
import { escapeHtml } from '../identity/authorize-page.js'
import { CONSOLE_CSS_PATH, CONSOLE_JS_PATH } from './console-assets.js'
import {
  ARTIFACT_LIMIT,
  AUDIT_LIMIT,
  DELIVERY_OUTCOME_LIMIT,
  GITHUB_INSTALLATION_LIMIT,
  GITHUB_LINK_LIMIT,
  HOST_LIMIT,
  type ArtifactSummary,
  type AuditRow,
  type BotRow,
  type ConsoleArtifactRow,
  type DeliveryBacklogRow,
  type DeliveryOutcomeRow,
  type GitHubInstallationRow,
  type GitHubLinkRow,
  type HostRow,
  type TriggerRow
} from './console-read-store.js'

export type PageKey = 'overview' | 'hosts' | 'connectors' | 'deliveries' | 'artifacts' | 'audit'

export type ConsoleSessionInfo = Readonly<{ email: string; displayName: string | null }>

// Every section is rendered from one of these, so a failed query can only become a visible error.
export type SectionResult<T> = { ok: true; value: T } | { ok: false }

const NAV: ReadonlyArray<{ key: PageKey; href: string; label: string }> = [
  { key: 'overview', href: '/admin', label: 'Overview' },
  { key: 'hosts', href: '/admin/hosts', label: 'Hosts' },
  { key: 'connectors', href: '/admin/connectors', label: 'Connectors' },
  { key: 'deliveries', href: '/admin/deliveries', label: 'Deliveries' },
  { key: 'artifacts', href: '/admin/artifacts', label: 'Artifacts' },
  { key: 'audit', href: '/admin/audit', label: 'Audit' }
]

const EMPTY = '<span class="muted">—</span>'

function text(value: string | null | undefined): string {
  return value === null || value === undefined || value.length === 0 ? EMPTY : escapeHtml(value)
}

export function formatTime(value: Date | null | undefined): string {
  if (!value) return '—'
  return `${value.toISOString().replace('T', ' ').slice(0, 16)} UTC`
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let amount = value / 1024
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`
}

function cell(label: string, value: string, className?: string): string {
  return `<td data-label="${escapeHtml(label)}"${className === undefined ? '' : ` class="${className}"`}>${value}</td>`
}

function sectionError(retryHref: string, what: string): string {
  return `<div class="panel-error" role="alert">Could not load ${escapeHtml(what)}. <a href="${escapeHtml(retryHref)}">Retry</a></div>`
}

function panelEmpty(message: string): string {
  return `<p class="panel-empty">${escapeHtml(message)}</p>`
}

function panel(options: {
  id?: string
  title: string
  note?: string
  body: string
}): string {
  const id = options.id === undefined ? '' : ` id="${escapeHtml(options.id)}"`
  const note =
    options.note === undefined ? '' : `<span class="panel-note">${escapeHtml(options.note)}</span>`
  return `<section class="panel"${id}>
<div class="panel-head"><h2>${escapeHtml(options.title)}</h2>${note}</div>
${options.body}
</section>`
}

function table(headers: string[], rows: string[]): string {
  const head = headers
    .map((header) => `<th scope="col">${escapeHtml(header)}</th>`)
    .join('')
  return `<div class="table-wrap"><table class="responsive">
<thead><tr>${head}</tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table></div>`
}

function pill(kind: 'ok' | 'warn' | 'danger' | 'neutral', label: string, live = false): string {
  return `<span class="pill ${kind}"${live ? ' data-live-state' : ''}>${escapeHtml(label)}</span>`
}

function signedIn(session: ConsoleSessionInfo): string {
  const email = `<strong>${escapeHtml(session.email)}</strong>`
  return session.displayName === null
    ? email
    : `${escapeHtml(session.displayName)} (${email})`
}

function retryHref(path: string): string {
  return path
}

// ---------------------------------------------------------------------------------------------

export function renderConsolePage(options: {
  title: string
  active: PageKey
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
  body: string
}): string {
  const nav = NAV.map((entry) => {
    const current = entry.key === options.active ? ' aria-current="page"' : ''
    return `<a href="${entry.href}"${current}>${entry.label}</a>`
  }).join('\n')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf-token" content="${escapeHtml(options.csrfToken)}">
<meta name="console-operator" content="${options.operator ? 'true' : 'false'}">
<title>${escapeHtml(options.title)} · Kairo Cloud console</title>
<link rel="stylesheet" href="${CONSOLE_CSS_PATH}">
<script src="${CONSOLE_JS_PATH}" defer></script>
</head>
<body data-operator="${options.operator ? 'true' : 'false'}">
<a class="skip-link" href="#main">Skip to content</a>
<header class="app-header">
<div class="masthead">
<span class="wordmark">Kairo Cloud</span>
<span class="badge">Console</span>
<div class="session"><span>Signed in as ${signedIn(options.session)}</span><button type="button" class="quiet" data-signout>Sign out</button></div>
</div>
<nav class="console-nav" aria-label="Console sections">
${nav}
</nav>
</header>
<main id="main">
${options.body}
</main>
<footer>Read-only console. Deleting an artifact and revoking a machine are audited actions.</footer>
<div id="console-live" class="visually-hidden" role="status" aria-live="polite"></div>
</body>
</html>`
}

export function renderConsoleError(message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kairo Cloud console</title>
<link rel="stylesheet" href="${CONSOLE_CSS_PATH}">
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<main id="main">
<h1>Console could not continue</h1>
<div class="panel-error" role="alert">${escapeHtml(message)}</div>
<p><a href="/admin/login">Start again</a></p>
</main>
</body>
</html>`
}

// ---------------------------------------------------------------------------------------------

function stat(label: string, value: string): string {
  return `<div class="stat"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`
}

function hostLabel(host: HostRow): string {
  return host.hostName ?? host.name ?? host.machineId
}

function hostNameById(hosts: readonly HostRow[]): Map<string, string> {
  return new Map(hosts.map((host) => [host.machineId, hostLabel(host)]))
}

function readinessBody(readiness: SectionResult<Readiness>, expectedMigration: number): string {
  if (!readiness.ok) return sectionError(retryHref('/admin'), 'deployment readiness')
  const value = readiness.value
  if (value.ready) {
    return `<div class="panel-body"><p>${pill('ok', 'Ready')} Schema is at migration ${value.current} (build expects ${expectedMigration}).</p></div>`
  }
  const missing =
    value.missing && value.missing.length > 0
      ? `<p class="muted">Missing tables: <span class="mono">${escapeHtml(value.missing.join(', '))}</span></p>`
      : ''
  return `<div class="panel-body">
<p>${pill('danger', 'Not ready')} <span class="mono">${escapeHtml(value.reason)}</span></p>
<p class="muted">Database <span class="mono">${escapeHtml(value.db)}</span> · migration <span class="mono">${value.current ?? 'unknown'}</span> · expected <span class="mono">${expectedMigration}</span></p>
${missing}
</div>`
}

function hostRows(hosts: readonly HostRow[]): string[] {
  return hosts.map((host) => {
    const state = host.revokedAt
      ? pill('danger', 'Revoked')
      : host.online
        ? pill('ok', 'Online')
        : pill('warn', 'Offline')
    return `<tr>
${cell('Host', `<span class="stack"><strong>${escapeHtml(hostLabel(host))}</strong><span class="mono muted">${escapeHtml(host.machineId)}</span></span>`)}
${cell('Platform', text(host.platform))}
${cell('Last poll', text(host.lastPollAt === null ? null : formatTime(host.lastPollAt)))}
${cell('State', state)}
</tr>`
  })
}

export function renderOverviewPage(input: {
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
  expectedMigration: number
  readiness: SectionResult<Readiness>
  hosts: SectionResult<HostRow[]>
  outcomes: SectionResult<DeliveryOutcomeRow[]>
  artifacts: SectionResult<ArtifactSummary>
  audit: SectionResult<AuditRow[]>
}): string {
  const hostCount = input.hosts.ok ? input.hosts.value.length : null
  const onlineCount = input.hosts.ok ? input.hosts.value.filter((host) => host.online).length : null
  const artifactCount = input.artifacts.ok ? String(input.artifacts.value.count) : 'Unavailable'
  const artifactSize = input.artifacts.ok ? formatBytes(input.artifacts.value.totalBytes) : 'Unavailable'

  const stats = `<dl class="stats">
${stat('Hosts', hostCount === null ? 'Unavailable' : String(hostCount))}
${stat('Online now', onlineCount === null ? 'Unavailable' : String(onlineCount))}
${stat('Artifacts', artifactCount)}
${stat('Artifact storage', artifactSize)}
</dl>`

  const readinessPanel = input.operator
    ? panel({ title: 'Deployment readiness', note: 'Operator only', body: readinessBody(input.readiness, input.expectedMigration) })
    : ''

  const hostsPanel = panel({
    title: 'Hosts',
    note: 'Showing the most recent 10',
    body: !input.hosts.ok
      ? sectionError(retryHref('/admin'), 'hosts')
      : input.hosts.value.length === 0
        ? panelEmpty('No machines have registered yet.')
        : table(['Host', 'Platform', 'Last poll', 'State'], hostRows(input.hosts.value.slice(0, 10)))
  })

  const outcomesPanel = panel({
    title: 'Recent delivery outcomes',
    note: `Showing the most recent 10 of up to ${DELIVERY_OUTCOME_LIMIT}`,
    body: !input.outcomes.ok
      ? sectionError(retryHref('/admin'), 'delivery outcomes')
      : input.outcomes.value.length === 0
        ? panelEmpty('No settled deliveries yet.')
        : table(
            ['Machine', 'Kind', 'Conversation', 'Outcome', 'Settled'],
            input.outcomes.value.slice(0, 10).map(
              (row) => `<tr>
${cell('Machine', `<span class="mono">${escapeHtml(row.machineId)}</span>`)}
${cell('Kind', escapeHtml(row.kind))}
${cell('Conversation', `<span class="mono">${escapeHtml(row.conversationKey)}</span>`)}
${cell('Outcome', pill(row.state === 'done' ? 'ok' : 'warn', row.state))}
${cell('Settled', text(row.settledAt === null ? null : formatTime(row.settledAt)))}
</tr>`
            )
          )
  })

  const auditPanel = panel({
    title: 'Newest audit entries',
    note: `Showing the most recent 8 of up to ${AUDIT_LIMIT}`,
    body: !input.audit.ok
      ? sectionError(retryHref('/admin'), 'audit entries')
      : input.audit.value.length === 0
        ? panelEmpty('No audit entries yet.')
        : `<div class="panel-body"><ul class="list">
${input.audit.value
  .slice(0, 8)
  .map(
    (row) =>
      `<li><span class="mono">${escapeHtml(row.kind)}</span> <span class="muted">${formatTime(row.createdAt)}</span></li>`
  )
  .join('\n')}
</ul><p class="muted"><a href="/admin/audit">Open the audit page</a> for the full stream.</p></div>`
  })

  return renderConsolePage({
    title: 'Overview',
    active: 'overview',
    session: input.session,
    csrfToken: input.csrfToken,
    operator: input.operator,
    body: `<div class="page-head"><h1>Overview</h1><p class="lede">${
      input.operator ? 'Readiness, hosts, deliveries, artifacts and the newest audit entries' : 'Hosts, deliveries, artifacts and the newest audit entries'
    } for this deployment.</p></div>
${stats}
${readinessPanel}
${hostsPanel}
${outcomesPanel}
${auditPanel}`
  })
}

// ---------------------------------------------------------------------------------------------

function botList(bots: readonly BotRow[]): string {
  if (bots.length === 0) return `<span class="muted">No bots in the last hello.</span>`
  return `<ul class="list">${bots
    .map((bot) => {
      const paused = bot.paused ? pill('warn', 'Paused') : pill('ok', 'Active')
      const details = [
        bot.agent.length > 0 ? escapeHtml(bot.agent) : '',
        bot.handle === null ? '' : `<span class="mono">${escapeHtml(bot.handle)}</span>`,
        `${bot.memberCount} members`,
        `${bot.shareCount} shares`,
        `${bot.workspaceCount} workspaces`
      ]
        .filter((entry) => entry.length > 0)
        .join(' · ')
      const purpose =
        bot.purpose === null || bot.purpose.length === 0
          ? ''
          : `<div class="muted">${escapeHtml(bot.purpose)}</div>`
      return `<li><strong>${escapeHtml(bot.name)}</strong> ${paused}<div class="muted">${details}</div>${purpose}</li>`
    })
    .join('')}</ul>`
}

function triggerList(triggers: readonly TriggerRow[]): string {
  if (triggers.length === 0) return `<span class="muted">No event rules.</span>`
  return `<ul class="list">${triggers
    .map((trigger) => {
      const fromCount = typeof trigger.rule.fromCount === 'number' ? trigger.rule.fromCount : 0
      const places = Array.isArray(trigger.rule.in)
        ? trigger.rule.in.filter((place): place is string => typeof place === 'string')
        : []
      const placeLine =
        places.length === 0
          ? '<div class="muted">Places: anywhere</div>'
          : `<div class="muted">Places: <span class="mono">${places.map((place) => escapeHtml(place)).join(', ')}</span></div>`
      return `<li><code>${escapeHtml(trigger.source)}</code> / <code>${escapeHtml(trigger.event)}</code> → automation <span class="mono">${escapeHtml(trigger.automationId)}</span>${
        fromCount > 0 ? ` <span class="muted">(${fromCount} source users)</span>` : ''
      }${placeLine}</li>`
    })
    .join('')}</ul>`
}

function revokeDialog(host: HostRow, index: number): string {
  const dialogId = `revoke-machine-${index}`
  const rowId = `host-row-${index}`
  return `<dialog id="${dialogId}" aria-labelledby="${dialogId}-title">
<form method="post" action="/admin/api/machines/${escapeHtml(encodeURIComponent(host.machineId))}/revoke" data-console-action data-row="${escapeHtml(rowId)}" data-success-status="Revoked" data-success-button="Revoked" data-success-message="Machine revoked.">
<h2 id="${dialogId}-title">Revoke this machine?</h2>
<p><strong>${escapeHtml(hostLabel(host))}</strong> will lose its host keys and cannot mint a connector token until it is paired again.</p>
<div class="dialog-field">
<label for="${dialogId}-totp">Authenticator code</label>
<input id="${dialogId}-totp" name="totp" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
</div>
<p class="dialog-error" data-action-error role="alert" hidden></p>
<div class="actions">
<button type="button" class="quiet" data-dialog-close>Cancel</button>
<button type="button" class="quiet" data-action-retry hidden>Try again</button>
<button type="submit" class="danger">Revoke machine</button>
</div>
</form>
</dialog>`
}

export function renderHostsPage(input: {
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
  hosts: SectionResult<HostRow[]>
  bots: SectionResult<BotRow[]>
  triggers: SectionResult<TriggerRow[]>
}): string {
  let body: string
  if (!input.hosts.ok) {
    body = sectionError(retryHref('/admin/hosts'), 'hosts')
  } else if (input.hosts.value.length === 0) {
    body = panelEmpty('No machines have registered yet.')
  } else if (!input.bots.ok || !input.triggers.ok) {
    body = sectionError(retryHref('/admin/hosts'), 'bots or event rules')
  } else {
    const botsByHost = new Map<string, BotRow[]>()
    for (const bot of input.bots.value) {
      const list = botsByHost.get(bot.machineId) ?? []
      list.push(bot)
      botsByHost.set(bot.machineId, list)
    }
    const triggersByHost = new Map<string, TriggerRow[]>()
    for (const trigger of input.triggers.value) {
      const list = triggersByHost.get(trigger.machineId) ?? []
      list.push(trigger)
      triggersByHost.set(trigger.machineId, list)
    }
    const dialogs: string[] = []
    const rows = input.hosts.value.map((host, index) => {
      const rowId = `host-row-${index}`
      const status = host.revokedAt
        ? pill('danger', 'Revoked')
        : host.online
          ? pill('ok', 'Polling', true)
          : pill('warn', 'Not polling', true)
      const poll =
        host.lastPollAt === null ? 'No poll yet' : `Last poll ${formatTime(host.lastPollAt)}`
      const action = host.revokedAt
        ? pill('danger', 'Revoked')
        : `<div class="actions"><button type="button" data-dialog-open="revoke-machine-${index}">Revoke machine…</button></div><p class="muted" data-row-status aria-live="polite"></p>`
      dialogs.push(revokeDialog(host, index))
      return `<tr id="${rowId}" data-state="${host.revokedAt ? 'revoked' : 'live'}">
${cell('Machine', `<span class="stack"><strong>${escapeHtml(hostLabel(host))}</strong><span class="mono muted">${escapeHtml(host.machineId)}</span>${host.orcaVersion === null ? '' : `<span class="muted">Kairo ${escapeHtml(host.orcaVersion)} · ${escapeHtml(host.runtime ?? '')}</span>`}</span>`)}
${cell('Platform', text(host.platform))}
${cell('Last seen', `${text(host.lastSeenAt === null ? null : formatTime(host.lastSeenAt))}<div class="muted">${escapeHtml(poll)}</div>`)}
${cell('Polling', `${status}${host.revokedAt ? '' : `<div class="muted">${host.lastPollAt === null ? '' : formatTime(host.lastPollAt)}</div>`}`)}
${cell('Bots (hello copy)', botList(botsByHost.get(host.machineId) ?? []))}
${cell('Event rules (copy)', triggerList(triggersByHost.get(host.machineId) ?? []))}
${cell('Action', action, 'cell-actions')}
</tr>`
    })
    body = `${table(
      ['Machine', 'Platform', 'Last seen', 'Polling', 'Bots (hello copy)', 'Event rules (copy)', 'Action'],
      rows
    )}
${dialogs.join('\n')}`
  }

  return renderConsolePage({
    title: 'Hosts',
    active: 'hosts',
    session: input.session,
    csrfToken: input.csrfToken,
    operator: input.operator,
    body: `<div class="page-head"><h1>Hosts</h1><p class="lede">One row per machine. Bots and event rules are copies from each host's last hello, not live state: the host owns them and the next hello overwrites them.</p></div>
${panel({ title: 'Machines', note: `Showing the most recent ${HOST_LIMIT} machines; bot and rule copies are capped at 500 each`, body })}`
  })
}

// ---------------------------------------------------------------------------------------------

export function renderConnectorsPage(input: {
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
  links: SectionResult<GitHubLinkRow[]>
  installations: SectionResult<GitHubInstallationRow[]>
}): string {
  const linksBody = !input.links.ok
    ? sectionError(retryHref('/admin/connectors'), 'GitHub links')
    : input.links.value.length === 0
      ? panelEmpty('No GitHub account is linked.')
      : table(
          ['Login', 'Linked at'],
          input.links.value.map(
            (link) => `<tr>
${cell('Login', `<span class="mono">${escapeHtml(link.login)}</span>`)}
${cell('Linked at', formatTime(link.linkedAt))}
</tr>`
          )
        )

  const installationsBody = !input.installations.ok
    ? sectionError(retryHref('/admin/connectors'), 'GitHub installations')
    : input.installations.value.length === 0
      ? panelEmpty('No GitHub App installation is registered.')
      : table(
          ['Account login', 'Selection', 'Repositories', 'Suspended'],
          input.installations.value.map(
            (installation) => `<tr>
${cell('Account login', `<span class="mono">${escapeHtml(installation.targetLogin)}</span><div class="muted">${escapeHtml(installation.targetType)}</div>`)}
${cell('Selection', text(installation.repositorySelection))}
${cell('Repositories', String(installation.repositories.length))}
${cell('Suspended', installation.suspendedAt === null ? pill('ok', 'No') : `${pill('danger', 'Yes')}<div class="muted">${formatTime(installation.suspendedAt)}</div>`)}
</tr>`
          )
        )

  return renderConsolePage({
    title: 'Connectors',
    active: 'connectors',
    session: input.session,
    csrfToken: input.csrfToken,
    operator: input.operator,
    body: `<div class="page-head"><h1>Connectors</h1><p class="lede">GitHub bindings for this account. Slack and Linear connectors are not implemented yet; only GitHub is connected today.</p></div>
${panel({ title: 'GitHub links', note: `Showing up to ${GITHUB_LINK_LIMIT} signed-in GitHub identities`, body: linksBody })}
${panel({ title: 'GitHub installations', note: `Showing up to ${GITHUB_INSTALLATION_LIMIT}; suspension is owned by GitHub`, body: installationsBody })}`
  })
}

// ---------------------------------------------------------------------------------------------

export function renderDeliveriesPage(input: {
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
  hosts: SectionResult<HostRow[]>
  backlog: SectionResult<DeliveryBacklogRow[]>
  outcomes: SectionResult<DeliveryOutcomeRow[]>
}): string {
  const names = input.hosts.ok ? hostNameById(input.hosts.value) : new Map<string, string>()
  const label = (machineId: string): string => names.get(machineId) ?? machineId

  const backlogBody = !input.backlog.ok
    ? sectionError(retryHref('/admin/deliveries'), 'delivery backlog')
    : input.backlog.value.length === 0
      ? panelEmpty('No deliveries have been queued yet.')
      : table(
          ['Host', 'Open', 'Oldest open', 'Expired in 24h', 'Last queued'],
          input.backlog.value.map(
            (row) => `<tr>
${cell('Host', `<strong>${escapeHtml(label(row.machineId))}</strong><div class="mono muted">${escapeHtml(row.machineId)}</div>`)}
${cell('Open', String(row.openCount))}
${cell('Oldest open', text(row.oldestOpenAt === null ? null : formatTime(row.oldestOpenAt)))}
${cell('Expired in 24h', String(row.expiredLast24h))}
${cell('Last queued', text(row.lastCreatedAt === null ? null : formatTime(row.lastCreatedAt)))}
</tr>`
          )
        )

  const outcomesBody = !input.outcomes.ok
    ? sectionError(retryHref('/admin/deliveries'), 'settled deliveries')
    : input.outcomes.value.length === 0
      ? panelEmpty('No settled deliveries yet.')
      : table(
          ['Host', 'Kind', 'Conversation', 'State', 'Outcome', 'Settled'],
          input.outcomes.value.map(
            (row) => `<tr>
${cell('Host', `<strong>${escapeHtml(label(row.machineId))}</strong><div class="mono muted">${escapeHtml(row.machineId)}</div>`)}
${cell('Kind', escapeHtml(row.kind))}
${cell('Conversation', `<span class="mono">${escapeHtml(row.conversationKey)}</span>`)}
${cell('State', pill(row.state === 'done' ? 'ok' : 'warn', row.state))}
${cell('Outcome', escapeHtml(row.state))}
${cell('Settled', text(row.settledAt === null ? null : formatTime(row.settledAt)))}
</tr>`
          )
        )

  return renderConsolePage({
    title: 'Deliveries',
    active: 'deliveries',
    session: input.session,
    csrfToken: input.csrfToken,
    operator: input.operator,
    body: `<div class="page-head"><h1>Deliveries</h1><p class="lede">Backlog per host and recently settled deliveries. Payloads and host results are never shown.</p></div>
${panel({ title: 'Backlog per host', note: 'Showing up to 100 hosts with deliveries', body: backlogBody })}
${panel({ title: 'Recent settled deliveries', note: `Showing the most recent ${DELIVERY_OUTCOME_LIMIT}`, body: outcomesBody })}`
  })
}

// ---------------------------------------------------------------------------------------------

function deleteDialog(artifact: ConsoleArtifactRow, index: number): string {
  const dialogId = `delete-artifact-${index}`
  const rowId = `artifact-row-${index}`
  const title = artifact.title ?? artifact.originalFileName ?? artifact.slug
  return `<dialog id="${dialogId}" aria-labelledby="${dialogId}-title">
<form method="post" action="/admin/api/artifacts/${escapeHtml(encodeURIComponent(artifact.slug))}/delete" data-console-action data-row="${escapeHtml(rowId)}" data-success-status="Deleted" data-success-button="Deleted" data-success-message="Artifact deleted.">
<h2 id="${dialogId}-title">Delete this artifact?</h2>
<p><strong>${escapeHtml(title)}</strong> will stop resolving at its public page and its stored files will be removed.</p>
<div class="dialog-field">
<label for="${dialogId}-totp">Authenticator code</label>
<input id="${dialogId}-totp" name="totp" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
</div>
<p class="dialog-error" data-action-error role="alert" hidden></p>
<div class="actions">
<button type="button" class="quiet" data-dialog-close>Cancel</button>
<button type="button" class="quiet" data-action-retry hidden>Try again</button>
<button type="submit" class="danger">Delete artifact</button>
</div>
</form>
</dialog>`
}

function publicArtifactUrl(baseUrl: string, slug: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/a/${encodeURIComponent(slug)}`
}

export function renderArtifactsPage(input: {
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
  artifacts: SectionResult<ConsoleArtifactRow[]>
  summary: SectionResult<ArtifactSummary>
  publicUrl: string
}): string {
  const summaryLine = input.summary.ok
    ? `<p class="lede">${escapeHtml(String(input.summary.value.count))} artifacts, ${escapeHtml(formatBytes(input.summary.value.totalBytes))} stored.</p>`
    : ''
  let body: string
  if (!input.artifacts.ok) {
    body = sectionError(retryHref('/admin/artifacts'), 'artifacts')
  } else if (input.artifacts.value.length === 0) {
    body = panelEmpty('No artifacts have been uploaded yet.')
  } else {
    const dialogs: string[] = []
    const rows = input.artifacts.value.map((artifact, index) => {
      const rowId = `artifact-row-${index}`
      const title = artifact.title ?? artifact.originalFileName ?? artifact.slug
      dialogs.push(deleteDialog(artifact, index))
      return `<tr id="${rowId}" data-state="live">
${cell('Slug', `<span class="stack"><code>${escapeHtml(artifact.slug)}</code><a href="${escapeHtml(publicArtifactUrl(input.publicUrl, artifact.slug))}" target="_blank" rel="noopener noreferrer">Open public page</a></span>`)}
${cell('Title', `<span class="stack"><strong>${escapeHtml(title)}</strong>${artifact.originalFileName === null || artifact.originalFileName === title ? '' : `<span class="muted">${escapeHtml(artifact.originalFileName)}</span>`}</span>`)}
${cell('Type', `<span class="mono">${escapeHtml(artifact.sourceContentType)}</span>`)}
${cell('Size', formatBytes(artifact.byteSize))}
${cell('Created', formatTime(artifact.createdAt))}
${cell('Expires', formatTime(artifact.expiresAt))}
${cell('Action', `<div class="actions"><button type="button" class="danger" data-dialog-open="delete-artifact-${index}">Delete…</button></div><p class="muted" data-row-status aria-live="polite"></p>`, 'cell-actions')}
</tr>`
    })
    body = `${table(
      ['Slug', 'Title', 'Type', 'Size', 'Created', 'Expires', 'Action'],
      rows
    )}
${dialogs.join('\n')}`
  }

  return renderConsolePage({
    title: 'Artifacts',
    active: 'artifacts',
    session: input.session,
    csrfToken: input.csrfToken,
    operator: input.operator,
    body: `<div class="page-head"><h1>Artifacts</h1>${summaryLine}<p class="lede">Public pages stay on the artifacts origin. Deleting one removes its page and stored files after a fresh authenticator code.</p></div>
${panel({ title: 'Artifacts', note: `Showing the most recent ${ARTIFACT_LIMIT}`, body })}`
  })
}

// ---------------------------------------------------------------------------------------------

export function renderAuditPage(input: {
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
  audit: SectionResult<AuditRow[]>
}): string {
  const body = !input.audit.ok
    ? sectionError(retryHref('/admin/audit'), 'audit entries')
    : input.audit.value.length === 0
      ? panelEmpty('No audit entries yet.')
      : table(
          ['Kind', 'Time'],
          input.audit.value.map(
            (row) => `<tr>
${cell('Kind', `<span class="mono">${escapeHtml(row.kind)}</span>`)}
${cell('Time', formatTime(row.createdAt))}
</tr>`
          )
        )

  return renderConsolePage({
    title: 'Audit',
    active: 'audit',
    session: input.session,
    csrfToken: input.csrfToken,
    operator: input.operator,
    body: `<div class="page-head"><h1>Audit</h1><p class="lede">Newest first. Only the kind and time are shown: the detail is deliberately not shown here.</p></div>
${panel({ title: 'Audit entries', note: `Showing the most recent ${AUDIT_LIMIT}`, body })}`
  })
}
