import type {
  MiotsuObjectiveEvidenceFinding,
  MiotsuObjectiveObservedReview
} from '../../../shared/miotsu/miotsu-objective-types'
import { mergeReviewFindings, parseFencedFindingsArray } from './miotsu-objective-review-findings'

export type MiotsuObjectiveReviewReport = Readonly<{
  verdict: MiotsuObjectiveObservedReview['verdict']
  headSha: string
  ref: string
  reviewer: string
  findingsRecorded: boolean
  findings: readonly MiotsuObjectiveEvidenceFinding[]
}>

const REVIEW_TEMPLATE_ECHOES = [
  'kairo objective review task',
  'the body is exactly',
  'a fenced json block',
  'the exact output block below is required',
  'general worker summary instruction does not apply'
] as const

/** A terminal screen can echo the review prompt; its instructions are not the reviewer's verdict. */
export function isObjectiveReviewTemplateEcho(text: string): boolean {
  const lower = text.toLowerCase()
  return REVIEW_TEMPLATE_ECHOES.some((marker) => lower.includes(marker))
}

/** A recovered printed verdict is complete only as the exact required block for the pinned head. */
export function parseCompleteObjectiveReviewReportText(
  text: string,
  messageId: string,
  pinnedHead: string,
  nonce: string
): MiotsuObjectiveReviewReport | null {
  if (messageId.length === 0 || nonce.length === 0 || isObjectiveReviewTemplateEcho(text)) {
    return null
  }
  const verdict = verdictLine(text)
  const headSha = commitLine(text)
  const issuedNonce = citedNonce(text)
  const structured = parseFencedFindingsArray(text)
  if (
    verdict === null ||
    headSha === null ||
    headSha !== pinnedHead ||
    issuedNonce !== nonce ||
    structured === null
  ) {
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

export function reviewVerdict(value: unknown): MiotsuObjectiveReviewReport['verdict'] | null {
  return value === 'approve' ||
    value === 'approved-with-findings-resolved' ||
    value === 'changes_requested'
    ? value
    : null
}

/** A review report must cite the exact commit it reviewed; nothing is inferred when it does not. */
export function citedCommit(text: string): string | null {
  return /\b(?:commit|head|sha)\s*[:=]?\s*([0-9a-f]{40})\b/i.exec(text)?.[1] ?? null
}

export function citedVerdict(text: string): MiotsuObjectiveReviewReport['verdict'] | null {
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

export function citedNonce(text: string): string | null {
  return /^[ \t]*nonce[ \t]*:[ \t]*([A-Za-z0-9_-]{4,64})[ \t]*$/im.exec(text)?.[1] ?? null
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
  return value === 'approved-with-findings-resolved'
    ? value
    : value === 'approve'
      ? 'approve'
      : 'changes_requested'
}

function commitLine(text: string): string | null {
  return /^[ \t]*commit[ \t]*:[ \t]*([0-9a-f]{40})[ \t]*$/im.exec(text)?.[1] ?? null
}
