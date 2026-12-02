import type {
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveStartResult,
  MiotsuObjectiveStatusResult,
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveFailResult,
  MiotsuObjectiveRecord,
  MiotsuObjectiveReleaseResult,
  MiotsuObjectiveSyncResult
} from '../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../shared/miotsu/miotsu-secret-redaction'

export function formatMiotsuObjectiveList(result: MiotsuObjectiveListResult): string {
  if (!result.ok) {
    return ''
  }
  if (result.page.items.length === 0) {
    return 'No objectives.'
  }
  const lines = result.page.items.map(formatObjectiveLine)
  if (result.page.nextCursor !== null) {
    lines.push(`next cursor: ${result.page.nextCursor}`)
  }
  return lines.join('\n')
}

export function formatMiotsuObjectiveRead(result: MiotsuObjectiveReadResult): string {
  return result.ok ? formatObjective(result.objective, result.etagVersion) : ''
}

export function formatMiotsuObjectiveClaim(result: MiotsuObjectiveClaimResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `Claimed ${result.objective.objectiveId} revision ${result.objective.revision}.`,
    formatAssociation(result.association),
    `claim: ${result.claimId}`,
    ...(result.replayed
      ? ['replayed: the server returned its stored claim; start still requires a fresh read.']
      : []),
    `Next: kairo miotsu objective start --objective ${result.objective.objectiveId} --run ${result.association.runId}`
  ].join('\n')
}

export function formatMiotsuObjectiveStart(result: MiotsuObjectiveStartResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `${result.resumed ? 'Resumed' : 'Started'} ${result.objective.objectiveId} revision ${result.objective.revision}.`,
    formatAssociation(result.association)
  ].join('\n')
}

export function formatMiotsuObjectiveStatus(result: MiotsuObjectiveStatusResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `Reported ${result.objective.status} for ${result.objective.objectiveId}.`,
    formatAssociation(result.association),
    ...(result.replayed ? ['replayed: the server returned its stored status report.'] : [])
  ].join('\n')
}

export function formatMiotsuObjectiveComplete(result: MiotsuObjectiveCompleteResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `Completed ${result.objective.objectiveId} revision ${result.objective.revision}.`,
    `receipts: ${result.receiptIds.join(', ')}`,
    formatAssociation(result.association)
  ].join('\n')
}

export function formatMiotsuObjectiveEvidence(result: MiotsuObjectiveEvidenceResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `Recorded receipt ${result.receipt.receiptId} for issue ${result.receipt.issueRef.identifier}.`,
    `outcome: ${result.receipt.outcome}`,
    ...(result.replayed ? ['replayed: the server already stored this receipt.'] : [])
  ].join('\n')
}

export function formatMiotsuObjectiveCancelClaim(result: MiotsuObjectiveCancelClaimResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `Cancelled ${result.objective.objectiveId} revision ${result.objective.revision}.`,
    formatAssociation(result.association)
  ].join('\n')
}

export function formatMiotsuObjectiveRelease(result: MiotsuObjectiveReleaseResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `Released ${result.objective.objectiveId} revision ${result.objective.revision}.`,
    formatAssociation(result.association)
  ].join('\n')
}

export function formatMiotsuObjectiveFail(result: MiotsuObjectiveFailResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `Failed ${result.objective.objectiveId} revision ${result.objective.revision}.`,
    formatAssociation(result.association)
  ].join('\n')
}

export function formatMiotsuObjectiveSync(result: MiotsuObjectiveSyncResult): string {
  if (!result.ok) {
    return ''
  }
  return [
    `${result.objective.objectiveId}: ${result.action}.`,
    formatAssociation(result.association)
  ].join('\n')
}

function formatObjectiveLine(objective: MiotsuObjectiveRecord): string {
  return `${objective.objectiveId}  r${objective.revision}  ${objective.status}  target ${objective.executionTarget.requested}  ${objective.requiredWork.length} required`
}

function formatObjective(objective: MiotsuObjectiveRecord, etagVersion: number): string {
  return [
    `${objective.objectiveId} revision ${objective.revision}`,
    `  status: ${objective.status}`,
    `  principal: ${redactMiotsuSecretText(objective.principalId)}`,
    `  desired outcome: ${redactMiotsuSecretText(singleLine(objective.desiredOutcome))}`,
    `  graph: ${redactMiotsuSecretText(objective.document.graphVersion)}`,
    `  target: ${objective.executionTarget.requested}`,
    `  version: ${etagVersion}`,
    `  repositories: ${objective.repositories
      .map((entry) => redactMiotsuSecretText(entry.repositoryRef))
      .join(', ')}`,
    `  required work: ${objective.requiredWork
      .map((entry) => `${entry.issueId} (${entry.issueKind})`)
      .join(', ')}`,
    `  limits: ${objective.policy.maxConcurrentIssues} concurrent, ${objective.policy.maxFilesChanged} files`,
    `  merge: ${objective.merge.authorized ? `authorized (${objective.merge.method})` : 'not authorized'}`,
    `  claims: ${
      objective.claims
        .map(
          (claim) =>
            `${redactMiotsuSecretText(claim.claimId)} ${claim.state} ${redactMiotsuSecretText(claim.executionRef)}`
        )
        .join(', ') || 'none'
    }`
  ].join('\n')
}

function formatAssociation(association: MiotsuObjectiveRunAssociation): string {
  return [
    `  run: ${redactMiotsuSecretText(association.runId)}`,
    `  executionRef: ${redactMiotsuSecretText(association.executionRef)}`,
    `  claim: ${association.claimId === null ? 'none' : redactMiotsuSecretText(association.claimId)}`,
    `  connection: ${association.connectionState}`,
    ...(association.lastError === null
      ? []
      : [`  last error: ${redactMiotsuSecretText(association.lastError)}`])
  ].join('\n')
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ')
}
