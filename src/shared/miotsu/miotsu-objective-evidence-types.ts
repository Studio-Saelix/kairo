import type { MiotsuObjectiveIssueKind } from './miotsu-objective-types'

export type MiotsuObjectiveEvidenceTest = Readonly<{
  name: string
  status: 'passed' | 'failed' | 'skipped'
  ref?: string
}>

export type MiotsuObjectiveEvidenceCriterion = Readonly<{
  criterion: string
  verified: boolean
  note?: string
}>

export type MiotsuObjectiveMergeDisposition = 'not_required' | 'not_authorized' | 'not_applicable'

/** One check result Kairo recorded for the pinned run and implementation. */
export type MiotsuObjectiveEvidenceCheck = Readonly<{
  name: string
  status: 'passed' | 'failed' | 'skipped'
  headSha?: string
  url?: string
}>

/**
 * What the run actually produced for one issue. The consumer validates this against the
 * objective's authoritative mapping and criteria before it builds a receipt.
 */
export type MiotsuObjectiveRunResult = Readonly<{
  issueId: number
  identifier: string
  issueKind: MiotsuObjectiveIssueKind
  repository: string
  branch: string
  changedFiles?: readonly string[]
  prRefs?: readonly Readonly<{ url: string; number?: number; headSha?: string }>[]
  implementationSha?: string
  mergeSha?: string
  mergeDisposition?: MiotsuObjectiveMergeDisposition
  mergeReason?: string
  criteria: readonly MiotsuObjectiveEvidenceCriterion[]
  tests: readonly MiotsuObjectiveEvidenceTest[]
  checks?: readonly MiotsuObjectiveEvidenceCheck[]
  ciRefs?: readonly string[]
  review: Readonly<{ outcome: 'approved' | 'changes_requested' | 'none'; ref?: string }>
  limitations?: readonly string[]
  completedAt: string
  outcome: 'completed' | 'failed' | 'cancelled' | 'partial'
}>

export type MiotsuObjectiveEvidenceReceipt = Readonly<{
  receiptId: string
  objectiveId: string
  claimId: string
  executionRef: string
  revision: number
  graphVersion: string
  issueRef: Readonly<{ issueId: number; identifier: string }>

  issueKind: MiotsuObjectiveIssueKind
  repository: string
  branch: string
  prRefs?: readonly Readonly<{ url: string; number?: number }>[]
  implementationSha?: string
  mergeSha?: string
  mergeDisposition?: MiotsuObjectiveMergeDisposition
  mergeReason?: string
  criteria: readonly MiotsuObjectiveEvidenceCriterion[]
  tests: readonly MiotsuObjectiveEvidenceTest[]
  ciRefs: readonly string[]
  review: Readonly<{ outcome: 'approved' | 'changes_requested' | 'none'; ref?: string }>
  limitations: readonly string[]
  completedAt: string
  outcome: MiotsuObjectiveRunResult['outcome']
}>
