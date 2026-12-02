import type {
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveFailResult,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveReleaseResult,
  MiotsuObjectiveStartResult,
  MiotsuObjectiveStatusResult,
  MiotsuObjectiveSyncResult
} from '../../shared/miotsu/miotsu-objective-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { printMiotsuResult } from '../output/command-result-output'
import { selection, stringArg, throwOnFailure } from './miotsu-command-args'
import {
  formatMiotsuObjectiveCancelClaim,
  formatMiotsuObjectiveClaim,
  formatMiotsuObjectiveComplete,
  formatMiotsuObjectiveEvidence,
  formatMiotsuObjectiveFail,
  formatMiotsuObjectiveList,
  formatMiotsuObjectiveRead,
  formatMiotsuObjectiveRelease,
  formatMiotsuObjectiveStart,
  formatMiotsuObjectiveStatus,
  formatMiotsuObjectiveSync
} from './miotsu-objective-format'

export const MIOTSU_OBJECTIVE_HANDLERS: Record<string, CommandHandler> = {
  'miotsu objective list': async ({ client, flags, json }) => {
    const response = await client.call<MiotsuObjectiveListResult>('miotsu.objective.list', {
      ...stringArg(flags, 'status'),
      ...stringArg(flags, 'updated-since', 'updatedSince'),
      ...stringArg(flags, 'limit'),
      ...stringArg(flags, 'cursor'),
      ...(flags.get('include-closed') === true ? { includeClosed: true } : {}),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveList)
  },
  'miotsu objective read': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const response = await client.call<MiotsuObjectiveReadResult>('miotsu.objective.read', {
      objective,
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveRead)
  },
  'miotsu objective claim': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const branch = getRequiredStringFlag(flags, 'branch')
    const response = await client.call<MiotsuObjectiveClaimResult>('miotsu.objective.claim', {
      objective,
      branch,
      ...stringArg(flags, 'repository'),
      ...stringArg(flags, 'target', 'executionTarget'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveClaim)
  },
  'miotsu objective start': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const response = await client.call<MiotsuObjectiveStartResult>('miotsu.objective.start', {
      objective,
      ...stringArg(flags, 'run', 'runId'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveStart)
  },
  'miotsu objective status': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const runId = getRequiredStringFlag(flags, 'run')
    const state = getRequiredStringFlag(flags, 'state')
    const response = await client.call<MiotsuObjectiveStatusResult>('miotsu.objective.status', {
      objective,
      runId,
      state,
      ...stringArg(flags, 'message'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveStatus)
  },
  'miotsu objective complete': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const runId = getRequiredStringFlag(flags, 'run')
    const receiptIds = receiptIdsOf(flags)
    const response = await client.call<MiotsuObjectiveCompleteResult>('miotsu.objective.complete', {
      objective,
      runId,
      ...(receiptIds.length === 0 ? {} : { receiptIds }),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveComplete)
  },
  'miotsu objective evidence': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const runId = getRequiredStringFlag(flags, 'run')
    const issueId = Number(getRequiredStringFlag(flags, 'issue'))
    if (!Number.isSafeInteger(issueId) || issueId < 0) {
      throw new RuntimeClientError('invalid_argument', '--issue must be a non-negative integer')
    }
    const response = await client.call<MiotsuObjectiveEvidenceResult>('miotsu.objective.evidence', {
      objective,
      runId,
      issueId,
      ...stringArg(flags, 'task', 'taskId'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveEvidence)
  },
  'miotsu objective cancel-claim': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const runId = getRequiredStringFlag(flags, 'run')
    const reason = getRequiredStringFlag(flags, 'reason')
    const response = await client.call<MiotsuObjectiveCancelClaimResult>(
      'miotsu.objective.cancelClaim',
      {
        objective,
        runId,
        reason,
        ...selection(flags)
      }
    )
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveCancelClaim)
  },
  'miotsu objective release': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const runId = getRequiredStringFlag(flags, 'run')
    const reason = getRequiredStringFlag(flags, 'reason')
    const response = await client.call<MiotsuObjectiveReleaseResult>('miotsu.objective.release', {
      objective,
      runId,
      reason,
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveRelease)
  },
  'miotsu objective fail': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const runId = getRequiredStringFlag(flags, 'run')
    const reason = getRequiredStringFlag(flags, 'reason')
    const response = await client.call<MiotsuObjectiveFailResult>('miotsu.objective.fail', {
      objective,
      runId,
      reason,
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveFail)
  },
  'miotsu objective sync': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const response = await client.call<MiotsuObjectiveSyncResult>('miotsu.objective.sync', {
      objective,
      ...stringArg(flags, 'run', 'runId'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printMiotsuResult(response, json, formatMiotsuObjectiveSync)
  }
}

function receiptIdsOf(flags: Map<string, string | boolean>): string[] {
  const value = getOptionalStringFlag(flags, 'receipts')
  return value === undefined
    ? []
    : value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
}
