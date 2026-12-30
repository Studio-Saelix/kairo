import type { ConsoleAction, ConsoleAnswer, ConsoleGroup } from '@orca-cloud/connector-contract'
import type { ConsoleActionRow } from '../src/actions/console-action-store.js'
import { hostLabel, hostState, machineLabel, type ConsoleData, type Wire } from './console-data.js'
import type { Tone } from './console-icons.js'
import { stepUpMessage } from './step-up-action.js'

export type SentAction = Wire<ConsoleActionRow>
export type ActionResult =
  | { ok: true; action: SentAction; answer: ConsoleAnswer }
  | { ok: false; code: string; message: string; answer: ConsoleAnswer }

const REFUSED: Readonly<Record<string, string>> = {
  switched_off: 'Its owner turned off changes from Kairo Cloud there.',
  revoked: 'The computer was revoked before it got this.',
  not_found: 'It’s no longer on that computer.',
  question_closed: 'This question is closed. It was answered already, or the bot moved on.',
  changed: 'It changed in Kairo since you opened it here.',
  not_running: 'That already ended.',
  busy: 'It’s busy right now. Stop it or wait until it’s done, then try again.',
  unsupported: 'This chat can’t do that.',
  too_long: 'It’s too long to open here. Open it in Kairo.',
  invalid: 'Kairo didn’t accept this.',
  failed: 'Kairo couldn’t do this. Try again, or do it in Kairo.'
}
const NOT_SENT: Readonly<Record<string, string>> = {
  invalid_action: 'Something here isn’t filled in right. Check it and try again.',
  computer_not_found: 'This computer is no longer connected.',
  too_many_actions: 'That was a lot at once. Wait a few seconds and try again.',
  too_many_waiting: 'Too much already waits for this computer. Try again once it’s back.'
}

const STATE_WORDS: Readonly<Record<SentAction['state'], { tone: Tone; word: string }>> = {
  waiting: { tone: 'wait', word: 'Waiting for the computer' },
  sent: { tone: 'good', word: 'Reached the computer' },
  done: { tone: 'done', word: 'Done' },
  refused: { tone: 'bad', word: 'Refused' },
  expired: { tone: 'bad', word: 'Not done in time' },
  replaced: { tone: 'quiet', word: 'Replaced by a newer one' },
  unknown: { tone: 'warn', word: 'Unclear, check in Kairo' }
}

const refusalWords = (reason: string | null): string =>
  REFUSED[reason ?? 'failed'] ?? 'Kairo couldn’t do this.'

export function sentState(action: SentAction): { tone: Tone; word: string; why?: string } {
  const state = STATE_WORDS[action.state]
  return action.state === 'refused' ? { ...state, why: refusalWords(action.reason) } : state
}

// As Kairo words its own switches, in Settings.
const SWITCHES: Readonly<Record<ConsoleGroup, string>> = {
  bots: 'Allow changes from Kairo Cloud',
  pulls: 'Allow pull requests and issues from Kairo Cloud'
}

/** Why nothing of this kind can be done on this computer from here, or null where it can. */
export function whyNoActions(
  data: ConsoleData,
  machineId: string,
  group: ConsoleGroup = 'bots'
): string | null {
  const report = data.work.body?.hosts.find((entry) => entry.machineId === machineId)
  const name = machineLabel(data, machineId)
  const isOn = group === 'bots' ? report?.takesActions : report?.groups?.includes(group)
  if (isOn === undefined || isOn === null) {
    return `${name} needs a newer Kairo before you can do this here.`
  }
  return isOn
    ? null
    : `To do this here, open Kairo on ${name}, go to Settings, then Bots, and turn on “${SWITCHES[group]}”.`
}

/** What a computer that is away does with this, said before anyone presses anything. */
export function awayNote(data: ConsoleData, machineId: string, isHeld: boolean): string | null {
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  if (host === undefined || hostState(host) === 'online') {
    return null
  }
  return isHeld
    ? `${hostLabel(host)} is away. This waits up to 24 hours for it.`
    : `${hostLabel(host)} is away. This only happens if it’s back within 5 minutes.`
}

export async function sendAction(
  request: {
    machineId: string
    requestId: string
    action: ConsoleAction
    totp?: string | undefined
  },
  csrfToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<ActionResult> {
  const refused = (code: string, answer: ConsoleAnswer = {}): ActionResult => ({
    ok: false,
    code,
    message: NOT_SENT[code] ?? REFUSED[code] ?? stepUpMessage(code),
    answer
  })
  let response: Response
  try {
    response = await fetchImpl('/admin/api/actions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'x-kairo-csrf': csrfToken
      },
      body: JSON.stringify(request)
    })
  } catch {
    return refused('network')
  }
  const body = (await response.json().catch(() => null)) as {
    error?: string
    action?: SentAction | null
    answer?: ConsoleAnswer
  } | null
  if (!response.ok || !body?.action) {
    return refused(body?.error ?? 'internal')
  }
  const { action, answer = {} } = body
  if (action.state === 'refused') {
    const said = refused(action.reason ?? 'failed', answer)
    return said.ok || answer.message === undefined ? said : { ...said, message: answer.message }
  }
  if (action.state === 'expired' || action.state === 'unknown') {
    const message =
      action.state === 'expired'
        ? 'The computer didn’t take this in time, so nothing happened.'
        : 'Kairo stopped while doing this. Check there whether it happened.'
    return { ok: false, code: action.state, message, answer }
  }
  return { ok: true, action, answer }
}
