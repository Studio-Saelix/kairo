import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuObjectiveObservedReview } from '../../../shared/miotsu/miotsu-objective-types'
import { workerStartOptionsAgent } from '../../runtime/orchestration/workers/launch/worker-launch-observation'
import {
  mergeReviewFindings,
  parseFencedFindingsArray,
  parseStructuredFindings
} from './miotsu-objective-review-findings'
import {
  findObjectiveReviewTask,
  objectiveReviewTaskHead,
  objectiveReviewTaskNonce
} from './miotsu-objective-review-task'
import {
  parseObjectiveReviewVerdictText,
  reviewVerdict,
  type MiotsuObjectiveReviewReport
} from './miotsu-objective-review-verdict-text'

export type MiotsuObjectiveReviewRead =
  | { ok: true; review: MiotsuObjectiveObservedReview }
  | { ok: false; message: string }

export type MiotsuObjectiveReviewTaskReportRead =
  | { ok: true; report: MiotsuObjectiveReviewReport }
  | { ok: false; message: string }

/**
 * A verdict counts only when the objective's own review Task, whose agent differs from the
 * implementation worker, reports the exact commit the Task was pinned to. No other Task can
 * supply a review, and an open blocking finding stays open unless explicitly accepted.
 */
export function readIndependentObjectiveReview(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    implementationHeadSha: string
    attempt: number
  }
): MiotsuObjectiveReviewRead {
  return readObjectiveReview(db, input, false)
}

/** The probe accepts a missing review as `none` so the executor can create the review Task first. */
export function readObjectiveReviewForProbe(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    implementationHeadSha: string
    attempt: number
  }
): MiotsuObjectiveReviewRead {
  return readObjectiveReview(db, input, true)
}

function readObjectiveReview(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    implementationHeadSha: string
    attempt: number
  },
  missingIsNone: boolean
): MiotsuObjectiveReviewRead {
  const implementationAgent = objectiveTaskWorkerAgent(db, input.implementationTaskId)
  if (implementationAgent === null) {
    return {
      ok: false,
      message: `review unavailable: the implementation worker for ${input.implementationTaskId} has no recorded agent, so independence cannot be proven.`
    }
  }
  const noReview = (message: string): MiotsuObjectiveReviewRead =>
    missingIsNone
      ? { ok: true, review: { verdict: 'none', findingsRecorded: false, findings: [] } }
      : { ok: false, message }
  const reportRead = readObjectiveReviewTaskReport(db, input)
  if (!reportRead.ok) {
    return noReview(reportRead.message)
  }
  const reviewTask = findObjectiveReviewTask(db, {
    runId: input.runId,
    implementationTaskId: input.implementationTaskId,
    attempt: input.attempt
  })
  const report = reportRead.report
  const reviewer = reviewTask === null ? null : objectiveTaskWorkerAgent(db, reviewTask.id)
  if (reviewer === null || reviewer.length === 0) {
    return noReview(
      `review unavailable: review Task ${reviewTask?.id ?? 'unknown'} has no recorded reviewer agent.`
    )
  }
  if (reviewer === implementationAgent) {
    return noReview(`review unavailable: ${reviewer} implemented and reviewed its own work.`)
  }
  return {
    ok: true,
    review: {
      verdict: report.verdict,
      ref: report.ref,
      reviewer,
      findingsRecorded: report.findingsRecorded,
      findings: report.findings
    }
  }
}

/** Reads only the pinned verdict block; independence stays a separate provenance check. */
export function readObjectiveReviewTaskReport(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    implementationHeadSha: string
    attempt: number
  }
): MiotsuObjectiveReviewTaskReportRead {
  const reviewTask = findObjectiveReviewTask(db, {
    runId: input.runId,
    implementationTaskId: input.implementationTaskId,
    attempt: input.attempt
  })
  if (reviewTask === null) {
    return {
      ok: false,
      message: `review unavailable: no review Task exists for implementation ${input.implementationTaskId} attempt ${input.attempt}.`
    }
  }
  if (reviewTask.status !== 'completed') {
    return {
      ok: false,
      message: `review unavailable: review Task ${reviewTask.id} is ${reviewTask.status}, not completed.`
    }
  }
  const pinnedHead = objectiveReviewTaskHead(reviewTask)
  if (pinnedHead !== input.implementationHeadSha) {
    return {
      ok: false,
      message: `review unavailable: review Task ${reviewTask.id} is pinned to ${pinnedHead ?? 'no commit'}, not ${input.implementationHeadSha}.`
    }
  }
  const nonce = objectiveReviewTaskNonce(reviewTask)
  if (nonce === null) {
    return {
      ok: false,
      message: `review unavailable: review Task ${reviewTask.id} has no issued nonce, so a verdict cannot be attributed.`
    }
  }
  const report = parseReviewReport(reviewTask.result, nonce, input.implementationHeadSha)
  if (report === null || report.headSha !== input.implementationHeadSha) {
    return {
      ok: false,
      message: `review_report_refused: review Task ${reviewTask.id} has no valid Verdict, Commit, Nonce and fenced findings array for ${input.implementationHeadSha}.`
    }
  }
  return { ok: true, report }
}

export function objectiveTaskWorkerAgent(db: OrchestrationDb, taskId: string): string | null {
  const dispatch = db.dispatches.getDispatchContext(taskId)
  if (dispatch === undefined) {
    return null
  }
  const options = db.workerDispatches.getWorkerDispatch(dispatch.id)?.start_options
  return options === undefined ? null : workerStartOptionsAgent(options)
}

function parseReviewReport(
  result: string | null,
  nonce: string,
  pinnedHead: string
): MiotsuObjectiveReviewReport | null {
  if (result === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result)
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }
  if (isRecord(parsed.review)) {
    const source = parsed.review
    const verdict = reviewVerdict(source.verdict)
    const headSha = typeof source.headSha === 'string' ? source.headSha : null
    const ref = typeof source.ref === 'string' && source.ref.length > 0 ? source.ref : null
    if (verdict === null || headSha === null || ref === null || source.nonce !== nonce) {
      return null
    }
    const body = typeof parsed.body === 'string' ? parsed.body : ''
    const structured =
      parseStructuredFindings(source.findings) ??
      parseStructuredFindings(parsed.findings) ??
      parseFencedFindingsArray(body)
    return {
      verdict,
      headSha,
      ref,
      reviewer: typeof source.reviewer === 'string' ? source.reviewer : '',
      findingsRecorded: structured !== null,
      findings: mergeReviewFindings(structured, body)
    }
  }
  // A real worker report is written by settleWorkerReport as provenance/body, with no review object.
  if (parsed.provenance !== 'worker_report') {
    return null
  }
  const body = typeof parsed.body === 'string' ? parsed.body : ''
  const messageId = typeof parsed.messageId === 'string' ? parsed.messageId : ''
  // The subject is metadata: it must never supply a Verdict, Commit or findings.
  return parseObjectiveReviewVerdictText(body, messageId, pinnedHead, nonce)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
