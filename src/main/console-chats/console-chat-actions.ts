// What a person does in a chat from Kairo Cloud's console, through native chat's own mutations.
import { createHash } from 'node:crypto'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import {
  CONSOLE_CHAT_LIMITS,
  type ConsoleChatFiles
} from '../../../cloud/packages/connector-contract/src/console-chat-messages'
import type { AgentSessionWireRefusal } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRewindReason } from '../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { AgentSessionMutationEnvelope } from '../../shared/agent-session/agent-session-wire'
import type { Bot } from '../../shared/bot-types'
import {
  refusedBecause,
  refusedSaying,
  type ConsoleOutcome
} from '../console-actions/console-action-outcome'
import {
  callerFor,
  envelope as mutationEnvelope
} from '../external-conversations/external-conversation-chat'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { CheckpointRestoreChange } from '../native-chat/checkpoints/git/git-checkpoint-restore-list'
import type { ConsoleChatRows } from './console-chat-session'
import type { ConsoleChatWatches } from './console-chat-watches'

export type ChatAction = Extract<ConsoleAction, { do: `chat.${string}` | `chatfiles.${string}` }>

export type ConsoleChatActionDeps = {
  bot: (botId: string) => Bot | undefined
  rows: Pick<ConsoleChatRows, 'open'>
  watches: ConsoleChatWatches
  host: () => Promise<StructuredAgentSessionHost>
}

export async function runChatAction(
  deps: ConsoleChatActionDeps,
  action: ChatAction
): Promise<ConsoleOutcome> {
  if (action.do === 'chat.open') {
    return deps.watches.open(action)
  }
  const bot = deps.bot(action.botId)
  const chat = bot && (await deps.rows.open(bot, action.chatId))
  if (!chat) {
    return refusedBecause('not_found')
  }
  const { sessionId } = chat
  const host = await deps.host()
  const asked = (method: string, fields: Record<string, unknown>): AgentSessionMutationEnvelope => {
    const made = mutationEnvelope(host, { sessionId }, method, fields)
    if (!made) {
      throw new Error('This chat has no session to act on.')
    }
    return made
  }
  const caller = callerFor({ sessionId })
  switch (action.do) {
    case 'chat.stop': {
      const { turnId } = action
      const stopped = await host.mutations.cancel(caller, {
        envelope: asked('agentSession.cancel', { turnId }),
        turnId
      })
      return stopped.ok && stopped.value.cancelled ? { ok: true } : refusedBecause('not_running')
    }
    case 'chat.queued': {
      const { messageId } = action
      if (action.now) {
        return sendQueuedNow(host, sessionId, messageId)
      }
      const taken = await host.queued.queuedMessageDelete(caller, {
        envelope: asked('agentSession.queuedMessageDelete', { messageId }),
        messageId
      })
      if (!taken.ok) {
        return refusedSaying('invalid', taken.refusal.message)
      }
      // The bot has it already, or it was taken back elsewhere.
      return taken.value.deleted ? { ok: true } : refusedBecause('changed')
    }
    case 'chatfiles.open': {
      const listed = await host.listRestoreForRewind(sessionId, action.itemId)
      return listed.ok
        ? { ok: true, answer: { files: consoleFiles(listed.changes) } }
        : refusedRewind(listed.reason)
    }
    case 'chat.back': {
      const { itemId, epoch: expectedEpoch, files } = action
      if (files !== undefined) {
        const listed = await host.listRestoreForRewind(sessionId, itemId)
        if (!listed.ok) {
          return refusedRewind(listed.reason)
        }
        const now = consoleFiles(listed.changes)
        if (now.version !== files) {
          return refusedBecause('changed', { files: now })
        }
      }
      const fields = {
        itemId,
        expectedEpoch,
        ...(files === undefined ? {} : { restoreFiles: true })
      }
      const back = await host.mutations.rewind(caller, {
        envelope: asked('agentSession.rewind', fields),
        ...fields
      })
      if (!back.ok) {
        return refusedRewind(rewindReason(back.refusal))
      }
      return back.value.filesRestored === false
        ? { ok: true, answer: { message: filesLeft(back.value.filesRollbackIncomplete === true) } }
        : { ok: true }
    }
  }
}

/** Reads something that waits now, ending the turn that runs where its agent can't take it midway. */
export async function sendQueuedNow(
  host: StructuredAgentSessionHost,
  sessionId: string,
  messageId: string
): Promise<ConsoleOutcome> {
  const method = 'agentSession.queuedMessageSend'
  const envelope = mutationEnvelope(host, { sessionId }, method, { messageId })
  if (!envelope) {
    return refusedBecause('not_found')
  }
  const sent = await host.queued.queuedMessageSend(callerFor({ sessionId }), {
    envelope,
    messageId
  })
  return sent.ok ? { ok: true } : refusedSaying('invalid', sent.refusal.message)
}

const filesLeft = (someChanged: boolean): string =>
  someChanged
    ? 'The chat went back, but not every file did, and some may have changed. Check them in Kairo.'
    : 'The chat went back, but its files could not, so they are as they were.'

const rewindReason = (refusal: AgentSessionWireRefusal): AgentSessionRewindReason | null =>
  refusal.rewindReason ?? null

function refusedRewind(reason: AgentSessionRewindReason | null): ConsoleOutcome {
  switch (reason) {
    case 'busy':
    case 'workspace-busy':
    case 'git-index-locked':
      return refusedBecause('busy')
    case 'stale-epoch':
    case 'invalid-target':
      return refusedBecause('changed')
    case 'unsupported':
    case 'history-not-paginated':
    case 'history-limit':
      return refusedBecause('unsupported')
    case 'checkpoint-unavailable':
      return refusedSaying('invalid', 'Kairo has no copy of the files from that moment.')
    case 'file-restore-failed':
      return refusedSaying('invalid', 'The files could not be restored, so nothing changed.')
    case 'folder-changed':
      return refusedBecause('changed')
    case 'folder-unverified':
      return refusedBecause('failed')
    case 'provider-refused':
    case 'proof-mismatch':
    case 'outcome-unknown':
    case null:
      return refusedBecause('failed')
  }
}

function consoleFiles(changes: readonly CheckpointRestoreChange[]): ConsoleChatFiles {
  const { files, path: longest } = CONSOLE_CHAT_LIMITS
  return {
    version: createHash('sha256').update(JSON.stringify(changes)).digest('hex'),
    files: changes.slice(0, files).map(({ path, change }) => ({
      path: path.length > longest ? `…${path.slice(1 - longest)}` : path,
      change
    })),
    total: changes.length
  }
}
