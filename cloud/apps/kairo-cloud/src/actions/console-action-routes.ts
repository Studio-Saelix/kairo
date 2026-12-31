import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import {
  CONSOLE_ACTION_GROUPS,
  ConsoleActionSchema,
  type ConsoleAction,
  type ConsoleAnswer
} from '@orca-cloud/connector-contract'
import { TokenBucket } from '../connector/connector-throttle.js'
import type { ConsoleSessionRow } from '../console/console-store.js'
import { findActionHost } from '../console/console-read-store.js'
import type { Database } from '../db/pool.js'
import { findOpenQuestion } from '../work/work-store.js'
import {
  CONSOLE_ACTION_LIMIT,
  findConsoleAction,
  listConsoleActions,
  newActionId,
  queueConsoleAction,
  type ConsoleActionRow
} from './console-action-store.js'
import type { ConsoleAnswers } from './console-answers.js'

// An automation's instructions at their longest, in a script that takes three bytes a letter, escaped.
const MAX_BODY_BYTES = 256 * 1024
// How long a page waits for a computer that is on. Past it, the action goes on and the page shows its state.
const ANSWER_WAIT_MS = 15_000
const ACTIONS_THROTTLE = { capacity: 30, refillPerMs: 1 / 1_000 } as const

const ActionRequestSchema = z.object({
  machineId: z.string().min(1).max(200),
  // Made once by the page for each press, so sending it again never does it twice.
  requestId: z.uuid(),
  action: ConsoleActionSchema,
  totp: z.string().max(16).optional()
})

type SessionVariables = { Variables: { consoleSession: ConsoleSessionRow } }
type Guard = MiddlewareHandler<SessionVariables>

export type ConsoleActionDeps = Readonly<{
  db: Database
  encryptionKey: Buffer
  answers: ConsoleAnswers
  requireSession: Guard
  csrfGuard: Guard
  // Null once it has spent a fresh authenticator code; otherwise the refusal to send.
  requireStepUp: (
    c: Context,
    accountId: string,
    code: string | undefined
  ) => Promise<Response | null>
  shutdown?: AbortSignal | undefined
  now?: () => number
  answerWaitMs?: number
}>

/** Whether an action can't be taken back, so a session alone isn't enough for it (ADR-0014). */
const needsCode = (
  action: ConsoleAction,
  question: { undoable?: true | undefined } | null
): boolean =>
  action.do === 'automation.delete' ||
  action.do === 'pull.merge' ||
  (action.do === 'chat.back' && action.files !== undefined) ||
  (action.do === 'question.answer' && question?.undoable !== true)

export function createConsoleActionRoutes(deps: ConsoleActionDeps): Hono<SessionVariables> {
  const { db, encryptionKey, answers } = deps
  const now = deps.now ?? (() => Date.now())
  const throttle = new TokenBucket({ ...ACTIONS_THROTTLE, now })
  const router = new Hono<SessionVariables>()

  const json = (c: Context, status: number, body: unknown): Response => {
    c.header('Cache-Control', 'no-store')
    return c.json(body, status as 200)
  }

  const answered = (
    c: Context,
    action: ConsoleActionRow | null,
    answer: ConsoleAnswer | null
  ): Response => json(c, 200, { action, ...(answer ? { answer } : {}) })

  router.get('/admin/api/actions', deps.requireSession, async (c) =>
    json(c, 200, {
      limit: CONSOLE_ACTION_LIMIT,
      actions: await listConsoleActions(db, c.get('consoleSession').accountId)
    })
  )

  router.post(
    '/admin/api/actions',
    deps.requireSession,
    deps.csrfGuard,
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => json(c, 413, { error: 'payload_too_large' })
    }),
    async (c) => {
      const { accountId } = c.get('consoleSession')
      if (throttle.take(accountId) > 0) {
        return json(c, 429, { error: 'too_many_actions' })
      }
      const parsed = ActionRequestSchema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) {
        return json(c, 400, { error: 'invalid_action' })
      }
      const { machineId, requestId, action, totp } = parsed.data
      // Only the page's own stream opens one, for as long as the page is there to see it.
      if (action.do === 'chat.open') {
        return json(c, 400, { error: 'invalid_action' })
      }
      // Sent again after a lost answer: what became of it, and no second code.
      const earlier = await findConsoleAction(db, accountId, machineId, { requestId })
      if (earlier) {
        return answered(c, earlier, null)
      }
      let question: { undoable?: true | undefined } | null = null
      if (action.do === 'question.answer') {
        question = await findOpenQuestion(db, encryptionKey, { accountId, machineId }, action)
        if (question === null) {
          return json(c, 409, { error: 'question_closed' })
        }
      }
      const isCoded = needsCode(action, question)
      // Everything that can refuse it comes before the code is spent.
      const host = await findActionHost(db, accountId, machineId)
      if (host === null) {
        return json(c, 404, { error: 'computer_not_found' })
      }
      if (!host.takes(CONSOLE_ACTION_GROUPS[action.do])) {
        return json(c, 409, { error: 'switched_off' })
      }
      if (isCoded) {
        const refusal = await deps.requireStepUp(c, accountId, totp)
        if (refusal) {
          return refusal
        }
      }
      const id = newActionId()
      const answer = host.isOnline
        ? answers.wait(id, deps.answerWaitMs ?? ANSWER_WAIT_MS, deps.shutdown)
        : null
      const queued = await db.withTransaction(async (tx) =>
        queueConsoleAction(tx, encryptionKey, {
          accountId,
          machineId,
          id,
          requestId,
          action,
          now: now()
        })
      )
      if (queued.kind === 'refused') {
        answers.settled(id)
        return json(c, 409, { error: 'switched_off' })
      }
      if (queued.kind === 'full') {
        answers.settled(id)
        return json(c, 429, { error: 'too_many_waiting' })
      }
      if (queued.kind === 'duplicate') {
        answers.settled(id)
        return answered(c, await findConsoleAction(db, accountId, machineId, { requestId }), null)
      }
      const given = answer ? await answer : null
      return answered(c, await findConsoleAction(db, accountId, machineId, { id }), given)
    }
  )

  return router
}
