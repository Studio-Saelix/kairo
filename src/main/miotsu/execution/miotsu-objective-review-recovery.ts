import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  DispatchContextRow,
  TaskRow,
  WorkerDispatchRow
} from '../../runtime/orchestration/db/orchestration-records'
import { getActiveDispatchForTask } from '../../runtime/orchestration/db/dispatch-context/task-dispatch-reconciliation'
import { parseDispatchUtcMs } from '../../runtime/orchestration/db/messages/dispatch-read-mail'
import { objectiveTaskWorkerAgent } from './miotsu-objective-review-provenance'
import { parseObjectiveReviewVerdictText } from './miotsu-objective-review-verdict-text'
import {
  findObjectiveReviewTask,
  objectiveReviewTaskHead,
  objectiveReviewTaskNonce
} from './miotsu-objective-review-task'

const TERMINAL_WORKER_STATES = new Set(['succeeded', 'failed', 'stopped', 'abandoned'])
const STOP_REPORT_PREFIXES = ['msg_stop_', 'msg_rest_']
const RECOVERABLE_REVIEW_STATUSES = new Set(['pending', 'ready', 'dispatched', 'failed'])

export type ObjectiveReviewRecordedOutput = Readonly<{
  messageId: string
  text: string
}>

export type ObjectiveReviewDispatchState = Readonly<{
  dispatch: DispatchContextRow | null
  worker: WorkerDispatchRow | null
  /** The worker stopped, exited, or its Dispatch settled: no later worker_done can arrive on it. */
  ended: boolean
  /** It stayed open with no complete output past the Task's own timeout. */
  timedOut: boolean
  timeoutMs: number
}>

/**
 * Everything the review Dispatch recorded as its own output: a Task result written without
 * worker_done, and the reports it sent while the Dispatch was open. The stop report carries the
 * worker's last output, so a verdict printed just before an unreported stop is still evidence.
 */
export function readObjectiveReviewRecordedOutput(
  db: OrchestrationDb,
  task: TaskRow
): ObjectiveReviewRecordedOutput[] {
  const outputs: ObjectiveReviewRecordedOutput[] = []
  if (task.result !== null && task.result.trim().length > 0) {
    const parsed = jsonRecord(task.result)
    if (parsed?.provenance === 'worker_report') {
      const body = typeof parsed.body === 'string' ? parsed.body : ''
      const messageId =
        typeof parsed.messageId === 'string' && parsed.messageId.length > 0
          ? parsed.messageId
          : `task:${task.id}`
      // The subject is metadata: it must never supply a Verdict, Commit or findings.
      outputs.push({ messageId, text: body })
    } else {
      outputs.push({ messageId: `task:${task.id}`, text: task.result })
    }
  }
  const dispatch = db.dispatches.getDispatchContext(task.id)
  if (dispatch === undefined) {
    return outputs
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two columns.
  const rows = db.db
    .prepare(
      `SELECT m.id, m.body
         FROM message_dispatch_provenance p
         JOIN messages m ON m.id = p.message_id
        WHERE p.dispatch_id = ? AND m.type <> 'heartbeat'
        ORDER BY m.sequence ASC`
    )
    .all(dispatch.id) as { id: string; body: string }[]
  for (const row of rows) {
    // The subject is metadata: it must never supply a Verdict, Commit or findings.
    outputs.push({ messageId: row.id, text: row.body })
  }
  return outputs
}

/** Reads where the review Dispatch stands without trusting the Task's stored status alone. */
export function readObjectiveReviewDispatchState(
  db: OrchestrationDb,
  task: TaskRow,
  timeoutSeconds: number
): ObjectiveReviewDispatchState {
  const active = getActiveDispatchForTask(db, task.id) ?? null
  const dispatch = active ?? db.dispatches.getDispatchContext(task.id) ?? null
  const worker =
    dispatch === null ? null : (db.workerDispatches.getWorkerDispatch(dispatch.id) ?? null)
  const stopped = dispatch !== null && hasStopReport(db, dispatch.id)
  const ended =
    dispatch === null ||
    !['pending', 'dispatched'].includes(dispatch.status) ||
    stopped ||
    (worker !== null && TERMINAL_WORKER_STATES.has(worker.state))
  const timeoutMs = dispatchTimeoutMs(worker) ?? timeoutSeconds * 1000
  const startedAt = dispatch === null ? Number.NaN : parseDispatchUtcMs(dispatch.created_at)
  const timedOut =
    !ended && Number.isFinite(startedAt) && timeoutMs > 0 && Date.now() - startedAt >= timeoutMs
  return { dispatch, worker, ended, timedOut, timeoutMs }
}

/**
 * A printed complete verdict is evidence even when the worker never sent worker_done. Settle the
 * review Task with that output so the ordinary provenance read attributes it: the reviewer must
 * differ from the implementer and every parser/citation check stays the same.
 */
export function recoverPrintedObjectiveReview(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    attempt: number
  }
): boolean {
  const reviewTask = findObjectiveReviewTask(db, input)
  if (reviewTask === null) {
    return false
  }
  if (!RECOVERABLE_REVIEW_STATUSES.has(reviewTask.status)) {
    return false
  }
  const pinnedHead = objectiveReviewTaskHead(reviewTask)
  const nonce = objectiveReviewTaskNonce(reviewTask)
  if (pinnedHead === null || nonce === null) {
    return false
  }
  const reviewer = objectiveTaskWorkerAgent(db, reviewTask.id)
  const implementer = objectiveTaskWorkerAgent(db, input.implementationTaskId)
  if (reviewer === null || implementer === null || reviewer === implementer) {
    return false
  }
  const output = readObjectiveReviewRecordedOutput(db, reviewTask)
    .map((entry) => ({
      entry,
      report: parseObjectiveReviewVerdictText(entry.text, entry.messageId, pinnedHead, nonce)
    }))
    .find((candidate) => candidate.report !== null)
  if (output === undefined || output.report === null) {
    return false
  }
  settleReviewAsCompleted(db, reviewTask, output.entry, pinnedHead)
  return true
}

export function settleReviewAsCompleted(
  db: OrchestrationDb,
  task: TaskRow,
  output: ObjectiveReviewRecordedOutput,
  pinnedHead: string
): void {
  const active = getActiveDispatchForTask(db, task.id)
  if (active !== undefined) {
    db.dispatchCompletion.completeDispatch(active.id)
  }
  if (db.tasks.getTask(task.id)?.status === 'completed') {
    return
  }
  db.taskStatus.updateTaskStatus(
    task.id,
    'completed',
    JSON.stringify({
      provenance: 'worker_report',
      outcome: 'succeeded',
      messageId: output.messageId,
      reportedBy: '',
      subject: 'Review verdict recovered from recorded output',
      body: output.text,
      filesModified: [],
      completedAt: new Date().toISOString(),
      recovered: { source: 'printed_output', dispatchId: active?.id ?? null, headSha: pinnedHead }
    })
  )
}

/** Settles a review attempt that cannot yield a verdict, so the bounded retry can start fresh. */
export function settleReviewAsUnavailable(
  db: OrchestrationDb,
  task: TaskRow,
  reason: string
): void {
  const active = getActiveDispatchForTask(db, task.id)
  if (active !== undefined) {
    // The worker stopped without reporting or stayed silent to its timeout: the assignment is settled.
    db.dispatchCompletion.failDispatch(active.id, reason, {
      workerProcessExited: true,
      workerStage: 'review_no_verdict'
    })
  }
  if (db.tasks.getTask(task.id)?.status === 'failed') {
    return
  }
  db.taskStatus.updateTaskStatus(
    task.id,
    'failed',
    JSON.stringify({ code: 'review_unavailable', message: reason })
  )
}

/** A live model notice shares the stop-report prefix but says the worker is still working. */
function hasStopReport(db: OrchestrationDb, dispatchId: string): boolean {
  const placeholders = STOP_REPORT_PREFIXES.map(() => 'm.id LIKE ?').join(' OR ')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two columns.
  const rows = db.db
    .prepare(
      `SELECT m.type, m.payload
         FROM messages m
         JOIN message_dispatch_provenance p ON p.message_id = m.id
        WHERE p.dispatch_id = ? AND (${placeholders})`
    )
    .all(dispatchId, ...STOP_REPORT_PREFIXES.map((prefix) => `${prefix}%`)) as {
    type: string
    payload: string | null
  }[]
  return rows.some(isTerminalStopReport)
}

function isTerminalStopReport(row: { type: string; payload: string | null }): boolean {
  if (row.type === 'status' || row.type === 'heartbeat') {
    return false
  }
  if (row.payload === null) {
    return true
  }
  const payload = jsonRecord(row.payload)
  if (payload === null) {
    return !/"(?:modelWait|backgroundWait)"/.test(row.payload)
  }
  return !('modelWait' in payload || 'backgroundWait' in payload)
}

function dispatchTimeoutMs(worker: WorkerDispatchRow | null): number | null {
  if (worker === null) {
    return null
  }
  const options = jsonRecord(worker.start_options)
  const timeoutMs = options?.timeoutMs
  return typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : null
}

function jsonRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to a non-null, non-array object above.
        (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
