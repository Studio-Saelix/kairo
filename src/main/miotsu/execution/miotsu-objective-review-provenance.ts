import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveEvidenceFinding,
  MiotsuObjectiveObservedReview
} from '../../../shared/miotsu/miotsu-objective-types'
import { workerStartOptionsAgent } from '../../runtime/orchestration/workers/launch/worker-launch-observation'
import { findObjectiveReviewTask, objectiveReviewTaskHead } from './miotsu-objective-review-task'

export type MiotsuObjectiveReviewReport = Readonly<{
  verdict: MiotsuObjectiveObservedReview['verdict']
  headSha: string
  ref: string
  reviewer: string
  findings: readonly MiotsuObjectiveEvidenceFinding[]
}>

export type MiotsuObjectiveReviewRead =
  | { ok: true; review: MiotsuObjectiveObservedReview }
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
  const implementationAgent = workerAgentOfTask(db, input.implementationTaskId)
  if (implementationAgent === null) {
    return {
      ok: false,
      message: `review unavailable: the implementation worker for ${input.implementationTaskId} has no recorded agent, so independence cannot be proven.`
    }
  }
  const reviewTask = findObjectiveReviewTask(db, {
    runId: input.runId,
    implementationTaskId: input.implementationTaskId,
    attempt: input.attempt
  })
  const noReview = (message: string): MiotsuObjectiveReviewRead =>
    missingIsNone ? { ok: true, review: { verdict: 'none', findings: [] } } : { ok: false, message }
  if (reviewTask === null) {
    return noReview(
      `review unavailable: no review Task exists for implementation ${input.implementationTaskId} attempt ${input.attempt}.`
    )
  }
  if (reviewTask.status !== 'completed') {
    return noReview(
      `review unavailable: review Task ${reviewTask.id} is ${reviewTask.status}, not completed.`
    )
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
      message: `review unavailable: review Task ${reviewTask.id} did not report commit ${input.implementationHeadSha}.`
    }
  }
  const reviewer = workerAgentOfTask(db, reviewTask.id)
  if (reviewer === null || reviewer.length === 0) {
    return {
      ok: false,
      message: `review unavailable: review Task ${reviewTask.id} has no recorded reviewer agent.`
    }
  }
  if (reviewer === implementationAgent) {
    return {
      ok: false,
      message: `review unavailable: ${reviewer} implemented and reviewed its own work.`
    }
  }
  return {
    ok: true,
    review: {
      verdict: report.verdict,
      ref: report.ref,
      reviewer,
      findings: report.findings
    }
  }
}

function workerAgentOfTask(db: OrchestrationDb, taskId: string): string | null {
  const dispatch = db.getDispatchContext(taskId)
  if (dispatch === undefined) {
    return null
  }
  const options = db.getWorkerDispatch(dispatch.id)?.start_options
  return options === undefined ? null : workerStartOptionsAgent(options)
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
    return {
      verdict,
      headSha,
      ref,
      reviewer: typeof source.reviewer === 'string' ? source.reviewer : '',
      findings: parseFindings(source.findings ?? parsed.findings)
    }
  }
  // A real worker report is written by settleWorkerReport as provenance/body, with no review object.
  if (parsed.provenance !== 'worker_report') {
    return null
  }
  const body = typeof parsed.body === 'string' ? parsed.body : ''
  const subject = typeof parsed.subject === 'string' ? parsed.subject : ''
  const messageId = typeof parsed.messageId === 'string' ? parsed.messageId : ''
  const headSha = citedCommit(`${subject}\n${body}`)
  const verdict = citedVerdict(`${subject}\n${body}`)
  if (headSha === null || verdict === null || messageId.length === 0) {
    return null
  }
  return {
    verdict,
    headSha,
    ref: `worker_report:${messageId}`,
    reviewer: '',
    findings: dedupeFindings([...parseFindings(parsed.findings), ...parseFindingsFromText(body)])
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
  const labelled = /\b(?:commit|head|sha)\s*[:=]?\s*([0-9a-f]{40})\b/i.exec(text)
  if (labelled !== null) {
    return labelled[1]
  }
  return /\b([0-9a-f]{40})\b/i.exec(text)?.[1] ?? null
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

function parseFindings(value: unknown): MiotsuObjectiveEvidenceFinding[] {
  if (!Array.isArray(value)) {
    return []
  }
  const findings: MiotsuObjectiveEvidenceFinding[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.summary !== 'string') {
      continue
    }
    findings.push({
      id: entry.id,
      severity: entry.severity === 'blocking' ? 'blocking' : 'non_blocking',
      status: entry.status === 'resolved' ? 'resolved' : 'open',
      summary: entry.summary,
      ...(typeof entry.acceptedBy === 'string' && entry.acceptedBy.length > 0
        ? { acceptedBy: entry.acceptedBy }
        : {}),
      ...(typeof entry.acceptedReason === 'string' ? { acceptedReason: entry.acceptedReason } : {})
    })
  }
  return findings
}

/** Real worker reports carry findings in prose; a line that opens a finding must not be dropped. */
function parseFindingsFromText(body: string): MiotsuObjectiveEvidenceFinding[] {
  const findings: MiotsuObjectiveEvidenceFinding[] = []
  for (const rawLine of body.split('\n')) {
    const line = rawLine.replace(/[[\]()]/g, ' ')
    const match =
      /^\s*(?:[-*]\s*)?(?:finding\s+)?([A-Za-z][\w.-]*)\s*:?\s*(blocking|non[_-]?blocking)\s*[\s,|]+\s*(open|resolved)\s*[:|—-]?\s*(.+)$/i.exec(
        line
      )
    if (match === null) {
      continue
    }
    findings.push({
      id: match[1],
      severity: match[2].toLowerCase().startsWith('non') ? 'non_blocking' : 'blocking',
      status: match[3].toLowerCase() === 'resolved' ? 'resolved' : 'open',
      summary: match[4].trim()
    })
  }
  const accepted =
    /^\s*accepted(?:\s+finding)?\s+([A-Za-z][\w.-]*)\s+by\s+([^\s:—-]+)\s*[:—-]\s*(.+)$/gim
  for (const match of body.matchAll(accepted)) {
    const finding = findings.find((entry) => entry.id === match[1])
    if (finding !== undefined) {
      findings[findings.indexOf(finding)] = {
        ...finding,
        acceptedBy: match[2],
        acceptedReason: match[3].trim()
      }
    }
  }
  return findings
}

function dedupeFindings(
  findings: readonly MiotsuObjectiveEvidenceFinding[]
): MiotsuObjectiveEvidenceFinding[] {
  return [...new Map(findings.map((finding) => [finding.id, finding])).values()]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
