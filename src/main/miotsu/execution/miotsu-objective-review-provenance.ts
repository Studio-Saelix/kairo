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
    const agent = workerAgentOfTask(db, task.id) ?? report.reviewer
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
      findings: changesRequested
        ? findings
        : findings.map((finding) => ({ ...finding, status: 'resolved' as const }))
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
  const source = isRecord(parsed.review) ? parsed.review : parsed
  const verdict =
    source.verdict === 'approve' ||
    source.verdict === 'approved-with-findings-resolved' ||
    source.verdict === 'changes_requested'
      ? source.verdict
      : null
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
