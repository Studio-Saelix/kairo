import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveEvidenceFinding,
  MiotsuObjectiveObservedReview
} from '../../../shared/miotsu/miotsu-objective-types'
import { workerStartOptionsAgent } from '../../runtime/orchestration/workers/launch/worker-launch-observation'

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
 * A verdict counts only when a review Task, whose agent differs from the implementation worker,
 * reports the exact observed commit and names where the review can be read.
 */
export function readIndependentObjectiveReview(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    implementationHeadSha: string
  }
): MiotsuObjectiveReviewRead {
  const implementationAgent = workerAgentOfTask(db, input.implementationTaskId)
  if (implementationAgent === null) {
    return {
      ok: false,
      message: `review unavailable: the implementation worker for ${input.implementationTaskId} has no recorded agent, so independence cannot be proven.`
    }
  }
  const reports: MiotsuObjectiveReviewReport[] = []
  for (const task of db.listTasks({ runId: input.runId })) {
    if (task.id === input.implementationTaskId || task.status !== 'completed') {
      continue
    }
    const report = parseReviewReport(task.result)
    if (report === null || report.headSha !== input.implementationHeadSha) {
      continue
    }
    const agent = workerAgentOfTask(db, task.id)
    if (agent === null || agent.length === 0 || agent === implementationAgent) {
      continue
    }
    reports.push({ ...report, reviewer: agent })
  }
  if (reports.length === 0) {
    return {
      ok: false,
      message: `review unavailable: no independent review Task reported commit ${input.implementationHeadSha}.`
    }
  }
  const changesRequested = reports.some((report) => report.verdict === 'changes_requested')
  const findings = dedupeFindings(reports.flatMap((report) => report.findings))
  const resolvedAtReview = reports.some(
    (report) => report.verdict === 'approved-with-findings-resolved'
  )
  const latest = reports.at(-1) ?? reports[0]
  return {
    ok: true,
    review: {
      verdict: changesRequested
        ? 'changes_requested'
        : resolvedAtReview
          ? 'approved-with-findings-resolved'
          : 'approve',
      ref: latest.ref,
      reviewer: latest.reviewer,
      // An approval never closes a finding the report left open; only an explicit resolution does.
      findings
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
    findings: parseFindings(parsed.findings)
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
      summary: entry.summary
    })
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
