import type { ConsoleActionName } from '@orca-cloud/connector-contract'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const dayAndClock = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
})
const exact = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

export const MOD_KEY = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'

export function formatClock(time: number): string {
  return clock.format(time)
}

export function formatExact(value: string): string {
  return exact.format(new Date(value))
}

export function formatWhen(value: string, now = Date.now()): string {
  const time = new Date(value).getTime()
  const age = now - time
  if (age < MINUTE && age > -MINUTE) {
    return 'Just now'
  }
  if (age > 0 && age < HOUR) {
    return `${Math.floor(age / MINUTE)} min ago`
  }
  if (age > 0 && age < DAY) {
    return `${Math.floor(age / HOUR)} h ago`
  }
  return dayAndClock.format(time)
}

export function formatUntil(value: string, now = Date.now()): string {
  const left = new Date(value).getTime() - now
  if (left <= 0) {
    return 'Expired'
  }
  if (left < HOUR) {
    return `In ${Math.max(1, Math.floor(left / MINUTE))} min`
  }
  if (left < DAY) {
    return `In ${Math.floor(left / HOUR)} h`
  }
  const days = Math.round(left / DAY)
  return `In ${days} ${days === 1 ? 'day' : 'days'}`
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B'
  }
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let amount = value
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${amount >= 10 || unit === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`
}

export function count(amount: number, one: string, many = `${one}s`): string {
  return `${amount} ${amount === 1 ? one : many}`
}

const SPELLED: Readonly<Record<string, string>> = {
  ci: 'CI',
  csrf: 'CSRF',
  github: 'GitHub',
  pr: 'pull request',
  totp: 'authenticator code'
}

// `console_artifact_deleted` and `pr_event` are stored names; the page shows them as words.
export function readableKind(kind: string): string {
  const words = kind
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((word) => SPELLED[word.toLowerCase()] ?? word)
    .join(' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const AUDIT_NAMES: Readonly<Record<string, string>> = {
  host_request_approved: 'Computer allowed to join',
  host_request_refused: 'Computer refused',
  host_request_locked: 'Join request closed after wrong codes',
  host_key_bound: 'Computer connected',
  machine_reinstated: 'Revoked computer came back',
  console_machine_revoked: 'Computer revoked'
}

export const ACTION_NAMES: Readonly<Record<ConsoleActionName, string>> = {
  'bot.message': 'Message to a bot',
  'bot.pause': 'Pause or resume a bot',
  'bot.open': 'Look at a bot’s settings',
  'bot.update': 'Change to a bot',
  'question.answer': 'Answer to a bot',
  'automation.open': 'Look at an automation',
  'automation.create': 'New automation',
  'automation.update': 'Change to an automation',
  'automation.pause': 'Pause or resume an automation',
  'automation.run': 'Run of an automation',
  'automation.stop': 'Stop of a run',
  'automation.delete': 'Delete of an automation'
}

const ACTION_ENDS: Readonly<Record<string, string>> = {
  done: 'done',
  refused: 'refused by the computer',
  expired: 'not done in time',
  unknown: 'unclear how it ended',
  unsupported: 'not known to the computer'
}

/** Names of the entries whose stored kind doesn't say enough by itself. */
export function auditName(kind: string): string {
  const [, end, action] = /^console_action(?:_([a-z]+))?\.(.+)$/.exec(kind) ?? []
  if (action !== undefined && Object.hasOwn(ACTION_NAMES, action)) {
    const name = ACTION_NAMES[action as keyof typeof ACTION_NAMES]
    return end === undefined ? `${name}, sent from here` : `${name}, ${ACTION_ENDS[end] ?? end}`
  }
  return AUDIT_NAMES[kind] ?? readableKind(kind)
}

const PLATFORMS: Readonly<Record<string, string>> = {
  linux: 'Linux',
  darwin: 'macOS',
  macos: 'macOS',
  win32: 'Windows',
  windows: 'Windows'
}

export function platformName(platform: string | null): string {
  return platform === null ? 'Unknown system' : (PLATFORMS[platform] ?? platform)
}

const AGENTS: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  opencode: 'OpenCode'
}

export function agentName(agent: string): string {
  return AGENTS[agent] ?? agent
}
