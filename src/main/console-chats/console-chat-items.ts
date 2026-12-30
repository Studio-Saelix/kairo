// One chat as Kairo Cloud's console may show it (ADR-0012): the words that were said, and of every step
// only its kind and the bare name of the file or app. What a tool was given, or answered, stays here.
import {
  CONSOLE_CHAT_LIMITS,
  type ConsoleChatItem,
  type ConsoleChatStep
} from '../../../cloud/packages/connector-contract/src/console-chat-messages'
import type {
  AgentJournalDiffItem,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalToolCallLifecycle } from '../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import { agentJournalItemSubagentId } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { isAgentSessionContextClear } from '../../shared/agent-session/conversation-context/agent-session-context-clear'
import { messageWords } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { connectorMessageShownText } from '../../shared/connector-asker-prompt'
import { slackMarkupShownText } from '../../shared/connectors/slack-message-markup'
import { getRuntimePathBasename } from '../../shared/file-access/cross-platform-path'
import { nativeChatMessageSenderFields } from '../../shared/native-chat-message-sender-fields'
import { companionDiffCallIdForItemId } from '../../shared/native-chat/tools/native-chat-companion-diff'
import {
  nativeChatToolCategory,
  type NativeChatToolCategory
} from '../../shared/native-chat/tools/native-chat-tool-icon'
import {
  createNormalizedToolInputDisplay,
  normalizeToolInput
} from '../../shared/native-chat/tools/native-chat-tool-summary'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

const LIMITS = CONSOLE_CHAT_LIMITS

const STEPS: Record<NativeChatToolCategory, ConsoleChatStep> = {
  read: 'read',
  search: 'search',
  listFiles: 'list',
  unknown: 'command',
  fileChange: 'edit',
  webSearch: 'web',
  browser: 'browser',
  mcpToolCall: 'app',
  subAgentActivity: 'worker',
  todoList: 'plan',
  other: 'tool'
}

const clipped = (text: string, limit: number): string => sliceAtCodeUnitLimit(text.trim(), limit)
export const consoleName = (name: string | null | undefined): { name?: string } => {
  const said = clipped(name ?? '', LIMITS.name)
  return said === '' ? {} : { name: said }
}

type ToolLike = Pick<AgentJournalToolCallItem, 'name' | 'input' | 'mcpIdentity'>

export function consoleStepOf(call: ToolLike): ConsoleChatStep {
  return STEPS[nativeChatToolCategory(call.name, call.mcpIdentity, call.input) ?? 'other']
}

function stepName(call: ToolLike, step: ConsoleChatStep): string | null {
  if (step === 'read' || step === 'edit') {
    const { filePath } = createNormalizedToolInputDisplay(normalizeToolInput(call.input))
    return filePath === null ? null : getRuntimePathBasename(filePath)
  }
  if (step === 'app') {
    return call.mcpIdentity?.server ?? call.name.split('__')[1] ?? null
  }
  return step === 'tool' ? call.name : null
}

const STEP_STATES = {
  running: 'running',
  completed: 'done',
  failed: 'failed',
  interrupted: 'stopped'
} as const

type Common = Pick<ConsoleChatItem, 'id' | 'at' | 'worker'>

const toolStep = (common: Common, call: AgentJournalToolCallItem): ConsoleChatItem => {
  const step = consoleStepOf(call)
  return {
    ...common,
    kind: 'step',
    step,
    ...consoleName(stepName(call, step)),
    state: STEP_STATES[agentJournalToolCallLifecycle(call) ?? 'completed'],
    ...(call.durationMs === undefined
      ? {}
      : { endedAt: common.at + Math.max(0, Math.trunc(call.durationMs)) })
  }
}

/** How many lines a whole patch adds and removes; nothing for one that was cut short. */
function changedLines({ patch }: AgentJournalDiffItem): { added?: number; removed?: number } {
  if (patch.truncated) {
    return {}
  }
  let added = 0
  let removed = 0
  for (const line of patch.head.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added += 1
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed += 1
    }
  }
  return added + removed === 0 ? {} : { added, removed }
}

const diffStep = (common: Common, diff: AgentJournalDiffItem): ConsoleChatItem => ({
  ...common,
  kind: 'step',
  step: 'edit',
  ...((diff.paths?.length ?? 1) > 1 ? {} : consoleName(getRuntimePathBasename(diff.path))),
  state: 'done',
  ...changedLines(diff)
})

type Said = { by: 'you' | 'bot' | 'other'; name?: string; words: string }

/** What another agent sent it: a message's own words, never the notice Kairo wraps around them. */
function mailWords(text: string, from: AgentMessageSource): string {
  const notice = orchestrationMailNotice(from)
  const parts = (notice?.messages ?? []).flatMap(({ content }) =>
    content ? [content.subject, ...(content.body ? [content.body] : [])] : []
  )
  if (parts.length > 0) {
    return parts.map(([start, end]) => text.slice(start, end)).join('\n')
  }
  return from.orchestration?.message === 'task' ? 'Handed it a task.' : 'Sent it a message.'
}

/** Null for what Kairo itself told the bot, which its chat doesn't show as a message either. */
function saidIn(item: AgentJournalRenderItem, body: AgentJournalMessageItem): Said | null {
  const words = messageWords(body)
  if (body.role === 'assistant') {
    return { by: 'bot', words }
  }
  if (body.role !== 'user') {
    return null
  }
  const sender = nativeChatMessageSenderFields(item.body, body.role)
  if (sender.orcaNotice || sender.restartContinuation || body.command?.idle) {
    return null
  }
  // What it was told to do is a prompt, so that stays here.
  if (body.origin === 'automation-run') {
    return {
      by: 'other',
      ...consoleName(sender.automationRun?.automation.name),
      words: 'Started this automation.'
    }
  }
  if (sender.from) {
    const names = sender.from.senders.flatMap(({ name }) => (name ? [name] : []))
    return { by: 'other', ...consoleName(names.join(', ')), words: mailWords(words, sender.from) }
  }
  const { asker } = sender
  if (asker) {
    // Kairo hands an app's message to the bot with notes of its own around it.
    const shown = connectorMessageShownText(words) ?? words
    return {
      by: 'other',
      ...consoleName(asker.name),
      words: (asker.source === 'slack' && slackMarkupShownText(shown)?.text) || shown
    }
  }
  const person = sender.typist?.own ? undefined : sender.typist?.name
  return person ? { by: 'other', ...consoleName(person), words } : { by: 'you', words }
}

function messageItem(
  common: Common,
  item: AgentJournalRenderItem,
  body: AgentJournalMessageItem,
  goesBack: boolean
): ConsoleChatItem | null {
  // A worker talks to its bot, not to the person.
  const said = common.worker === undefined ? saidIn(item, body) : null
  const words = said?.words.trim() ?? ''
  if (said === null || words === '') {
    return null
  }
  const text = clipped(words, LIMITS.text)
  return {
    ...common,
    kind: 'said',
    by: said.by,
    ...(said.name === undefined ? {} : { name: said.name }),
    text,
    ...(body.role === 'assistant' && body.state === 'running' ? { live: true } : {}),
    ...(text.length < words.length || item.shortened ? { cut: true } : {}),
    ...(goesBack ? { back: true } : {})
  }
}

/** One record of a chat as the console shows it, or null for what stays on this computer. */
export function consoleChatItem(
  item: AgentJournalRenderItem,
  goesBack: boolean
): ConsoleChatItem | null {
  const { body } = item
  const worker = agentJournalItemSubagentId(item)
  const common: Common = {
    id: item.itemId,
    at: Math.max(0, Math.trunc(item.observedAt)),
    ...(worker === null ? {} : { worker })
  }
  if (common.id.length > LIMITS.id) {
    return null
  }
  if (isAgentSessionContextClear(body)) {
    return { ...common, kind: 'note', note: 'cleared' }
  }
  const turn = readAgentJournalTurn(body)
  if (turn) {
    return turn.state === 'interrupted' && turn.steered !== true
      ? {
          ...common,
          ...(turn.completedAt === undefined ? {} : { at: Math.trunc(turn.completedAt) }),
          kind: 'note',
          note: 'stopped'
        }
      : null
  }
  switch (body.kind) {
    case 'message':
      return messageItem(common, item, body, goesBack)
    case 'tool-call':
      return toolStep(common, body)
    case 'diff':
      // Some agents say an edit twice, as the call and as its result.
      return companionDiffCallIdForItemId(item.itemId) === null ? diffStep(common, body) : null
    case 'approval':
    case 'question': {
      const isOpen = body.resolution.state === 'pending'
      // An approval names the command or file it is about, so only that one waits is said.
      const text = body.kind === 'question' ? clipped(body.question, LIMITS.text) : ''
      return {
        ...common,
        kind: 'note',
        note: 'asks',
        ...(text === '' ? {} : { text }),
        ...(isOpen ? { open: true } : {})
      }
    }
    case 'status':
      return statusNote(common, body)
    // Kairo's own marks between messages; the console has no place for them.
    case 'agent-handoff':
    case 'agent-start':
    case 'automation-run-not-started':
    case 'automation-saved':
    case 'bot-item-note':
    case 'tool-added':
    case 'turn':
    case 'wait-ended':
      break
  }
  return null
}

function statusNote(
  common: Common,
  body: Extract<AgentJournalRenderItem['body'], { kind: 'status' }>
): ConsoleChatItem | null {
  if (body.compaction) {
    return { ...common, kind: 'note', note: 'shortened' }
  }
  // Its sentence can quote what a program answered, so the console only says that something failed.
  return body.failure ? { ...common, kind: 'note', note: 'problem' } : null
}
