import type { ConsoleActionName } from '@orca-cloud/connector-contract'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// The page is in English, so its days and times read the same way everywhere: `21 Dec`, `06:30`.
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const exact = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium' })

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
  if (age > 0 && age < DAY) {
    return `${formatSpan(age)} ago`
  }
  return daysFromToday(time, now) === -1 ? 'Yesterday' : day.format(time)
}

/** The same, inside a sentence. */
export const ago = (value: string): string =>
  formatWhen(value).replace(/^(Just|Yesterday)/, (word) => word.toLowerCase())

function daysFromToday(time: number, now = Date.now()): number {
  return Math.round(
    (new Date(time).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY
  )
}

/** A clock time for today, and the day alone for any other. */
export function formatDay(time: number): string {
  const days = daysFromToday(time)
  return days === 0 ? clock.format(time) : days === -1 ? 'Yesterday' : day.format(time)
}

/** `Today`, `Tomorrow`, `Mon 28 Dec`, or the date where it is further off. */
export function formatComing(time: number): string {
  const days = daysFromToday(time)
  if (days === 0) {
    return 'Today'
  }
  return days === 1
    ? 'Tomorrow'
    : days < 7
      ? `${weekday.format(time)} ${day.format(time)}`
      : day.format(time)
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

/** How long something has gone on: `30 min`, `3 h 10`, `2 days`. */
export function formatSpan(time: number): string {
  const minutes = Math.max(0, Math.floor(time / MINUTE))
  if (minutes < 60) {
    return `${minutes}\u00a0min`
  }
  const hours = Math.floor(minutes / 60)
  return hours < 48
    ? `${hours}\u00a0h\u00a0${String(minutes % 60).padStart(2, '0')}`
    : `${Math.floor(hours / 24)}\u00a0days`
}

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']

/** A count that opens a sentence. */
export function spelled(amount: number): string {
  return NUMBERS[amount] ?? String(amount)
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
  'chat.open': 'Look at a chat',
  'chat.stop': 'Stop of a bot’s turn',
  'chat.queued': 'Change to a waiting message',
  'chat.back': 'Chat taken back a step',
  'chatfiles.open': 'Look at which files would go back',
  'question.answer': 'Answer to a bot',
  'automation.open': 'Look at an automation',
  'automation.create': 'New automation',
  'automation.update': 'Change to an automation',
  'automation.pause': 'Pause or resume an automation',
  'automation.run': 'Run of an automation',
  'automation.stop': 'Stop of a run',
  'automation.delete': 'Delete of an automation',
  'pull.open': 'Look at a pull request',
  'pull.create': 'New pull request',
  'pull.comment': 'Comment on a pull request',
  'pull.ready': 'Pull request marked ready',
  'pull.review': 'Ask for a review',
  'pull.rerun': 'Rerun of failed checks',
  'pull.merge': 'Merge of a pull request',
  'branch.open': 'Look at a branch',
  'issue.open': 'Look at an issue',
  'issue.create': 'New issue',
  'issue.move': 'Move of an issue',
  'issue.comment': 'Comment on an issue',
  'issue.link': 'Pull request linked to an issue',
  'places.open': 'Look at where an issue can go'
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
