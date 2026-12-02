import type {
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveStartResult,
  MiotsuObjectiveStatusResult,
  MiotsuObjectiveSyncResult
} from '../../shared/miotsu/miotsu-objective-types'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalJsonFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'
import { selection, stringArg, throwOnFailure } from './miotsu-command-args'
import {
  formatMiotsuObjectiveCancelClaim,
  formatMiotsuObjectiveClaim,
  formatMiotsuObjectiveComplete,
  formatMiotsuObjectiveEvidence,
  formatMiotsuObjectiveList,
  formatMiotsuObjectiveRead,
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
    printResult(response, json, formatMiotsuObjectiveList)
  },
  'miotsu objective read': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const response = await client.call<MiotsuObjectiveReadResult>('miotsu.objective.read', {
      objective,
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveRead)
  },
  'miotsu objective claim': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const branch = getRequiredStringFlag(flags, 'branch')
    const response = await client.call<MiotsuObjectiveClaimResult>('miotsu.objective.claim', {
      objective,
      branch,
      ...stringArg(flags, 'target', 'executionTarget'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveClaim)
  },
  'miotsu objective start': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const response = await client.call<MiotsuObjectiveStartResult>('miotsu.objective.start', {
      objective,
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveStart)
  },
  'miotsu objective status': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const state = getRequiredStringFlag(flags, 'state')
    const response = await client.call<MiotsuObjectiveStatusResult>('miotsu.objective.status', {
      objective,
      state,
      ...stringArg(flags, 'message'),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveStatus)
  },
  'miotsu objective complete': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const receiptIds = receiptIdsOf(flags)
    const response = await client.call<MiotsuObjectiveCompleteResult>('miotsu.objective.complete', {
      objective,
      ...(receiptIds.length === 0 ? {} : { receiptIds }),
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveComplete)
  },
  'miotsu objective evidence': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const result = parseResult(flags)
    const response = await client.call<MiotsuObjectiveEvidenceResult>('miotsu.objective.evidence', {
      objective,
      result,
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveEvidence)
  },
  'miotsu objective cancel-claim': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const reason = getRequiredStringFlag(flags, 'reason')
    const response = await client.call<MiotsuObjectiveCancelClaimResult>(
      'miotsu.objective.cancelClaim',
      {
        objective,
        reason,
        ...selection(flags)
      }
    )
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveCancelClaim)
  },
  'miotsu objective sync': async ({ client, flags, json }) => {
    const objective = getRequiredStringFlag(flags, 'objective')
    const response = await client.call<MiotsuObjectiveSyncResult>('miotsu.objective.sync', {
      objective,
      ...selection(flags)
    })
    throwOnFailure(response.result)
    printResult(response, json, formatMiotsuObjectiveSync)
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

function parseResult(flags: Map<string, string | boolean>): unknown {
  const value = getOptionalJsonFlag(flags, 'result')
  if (value === undefined) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --result <json>')
  }
  try {
    return JSON.parse(value)
  } catch {
    throw new RuntimeClientError('invalid_argument', '--result must be valid JSON')
  }
}
