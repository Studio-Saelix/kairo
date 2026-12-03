import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveEvidenceFinding,
  MiotsuObjectiveObservedReview
} from '../../../shared/miotsu/miotsu-objective-types'
import { workerStartOptionsAgent } from '../../runtime/orchestration/workers/launch/worker-launch-observation'
import {
  mergeReviewFindings,
  parseFencedFindingsArray,
  parseStructuredFindings,
  parseStructuredFindingsFromText
} from './miotsu-objective-review-findings'
import { findObjectiveReviewTask, objectiveReviewTaskHead } from './miotsu-objective-review-task'

export type MiotsuObjectiveReviewReport = Readonly<{
  verdict: MiotsuObjectiveObservedReview['verdict']
  headSha: string
  ref: string
  reviewer: string
  findingsRecorded: boolean
  findings: readonly MiotsuObjectiveEvidenceFinding[]
}>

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
  const report = parseReviewReport(reviewTask.result)
  if (report === null || report.headSha !== input.implementationHeadSha) {
    return {
      ok: false,
      message: `review report refused: review Task ${reviewTask.id} has no Verdict and Commit for ${input.implementationHeadSha}.`
    }
  }
  return { ok: true, report }
}

export function objectiveTaskWorkerAgent(db: OrchestrationDb, taskId: string): string | null {
  const dispatch = db.getDispatchContext(taskId)
  if (dispatch === undefined) {
    return null
  }
  const options = db.getWorkerDispatch(dispatch.id)?.start_options
  return options === undefined ? null : workerStartOptionsAgent(options)
}

const REVIEW_TEMPLATE_ECHOES = [
  'kairo objective review task',
  'the body is exactly',
  'a fenced json block',
  'the exact output block below is required',
  'general worker summary instruction does not apply'
] as const

/** A terminal screen can echo the review prompt; its instructions are not the reviewer's verdict. */
function isObjectiveReviewTemplateEcho(text: string): boolean {
  const lower = text.toLowerCase()
  return REVIEW_TEMPLATE_ECHOES.some((marker) => lower.includes(marker))
}

/** A recovered printed verdict is complete only as the exact required block for the pinned head. */
export function parseCompleteObjectiveReviewReportText(
  text: string,
  messageId: string,
  pinnedHead: string
): MiotsuObjectiveReviewReport | null {
  if (messageId.length === 0 || isObjectiveReviewTemplateEcho(text)) {
    return null
  }
  const verdict = verdictLine(text)
  const headSha = commitLine(text)
  const structured = parseFencedFindingsArray(text)
  if (verdict === null || headSha === null || headSha !== pinnedHead || structured === null) {
    return null
  }
  return {
    verdict,
    headSha,
    ref: `worker_report:${messageId}`,
    reviewer: '',
    findingsRecorded: true,
    findings: mergeReviewFindings(structured, text)
  }
}

function parseReviewReport(result: string | null): MiotsuObjectiveReviewReport | null {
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
    if (verdict === null || headSha === null || ref === null) {
      return null
    }
    const body = typeof parsed.body === 'string' ? parsed.body : ''
    const structured =
      parseStructuredFindings(source.findings) ??
      parseStructuredFindings(parsed.findings) ??
      parseStructuredFindingsFromText(body)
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
  const subject = typeof parsed.subject === 'string' ? parsed.subject : ''
  const messageId = typeof parsed.messageId === 'string' ? parsed.messageId : ''
  const text = `${subject}\n${body}`
  if (isObjectiveReviewTemplateEcho(text)) {
    return null
  }
  const headSha = citedCommit(text)
  const verdict = citedVerdict(text)
  if (headSha === null || verdict === null || messageId.length === 0) {
    return null
  }
  const structured =
    parseStructuredFindings(parsed.findings) ?? parseStructuredFindingsFromText(body)
  return {
    verdict,
    headSha,
    ref: `worker_report:${messageId}`,
    reviewer: '',
    findingsRecorded: structured !== null,
    findings: mergeReviewFindings(structured, body)
  }
}

function reviewVerdict(value: unknown): MiotsuObjectiveReviewReport['verdict'] | null {
  return value === 'approve' ||
    value === 'approved-with-findings-resolved' ||
    value === 'changes_requested'
    ? value
    : null
}

/** A review report must cite the exact commit it reviewed; nothing is inferred when it does not. */
function citedCommit(text: string): string | null {
  return /\b(?:commit|head|sha)\s*[:=]?\s*([0-9a-f]{40})\b/i.exec(text)?.[1] ?? null
}

function verdictLine(text: string): MiotsuObjectiveReviewReport['verdict'] | null {
  const match =
    /^[ \t]*verdict[ \t]*:[ \t]*(approved-with-findings-resolved|changes[ _]requested|approve)[ \t]*$/im.exec(
      text
    )
  if (match === null) {
    return null
  }
  const value = match[1].toLowerCase().replace(/[ _]/g, '_')
  if (value === 'approved-with-findings-resolved') {
    return 'approved-with-findings-resolved'
  }
  return value === 'approve' ? 'approve' : 'changes_requested'
}

function commitLine(text: string): string | null {
  return /^[ \t]*commit[ \t]*:[ \t]*([0-9a-f]{40})[ \t]*$/im.exec(text)?.[1] ?? null
}

function citedVerdict(text: string): MiotsuObjectiveReviewReport['verdict'] | null {
  const match =
    /\bverdict\s*[:=]\s*(approved-with-findings-resolved|changes[ _]requested|approve)\b/i.exec(
      text
    )
  if (match === null) {
    return null
  }
  const value = match[1].toLowerCase().replace(/[ _]/g, '_')
  if (value === 'approved-with-findings-resolved') {
    return 'approved-with-findings-resolved'
  }
  return value === 'approve' ? 'approve' : 'changes_requested'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
