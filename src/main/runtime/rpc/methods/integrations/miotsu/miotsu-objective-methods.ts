import { defineMethod } from '../../../core'
import {
  getMiotsuObjectiveService,
  startMiotsuObjectiveStatusScheduler
} from '../../../../../miotsu/execution/miotsu-objective-scheduler'
import { parseMiotsuObjectiveRunResult } from '../../../../../miotsu/execution/miotsu-objective-result-model'
import {
  MiotsuObjectiveCancelClaim,
  MiotsuObjectiveClaim,
  MiotsuObjectiveComplete,
  MiotsuObjectiveEvidence,
  MiotsuObjectiveList,
  MiotsuObjectiveRead,
  MiotsuObjectiveStart,
  MiotsuObjectiveStatus,
  MiotsuObjectiveSync
} from '../../../../../../shared/rpc-contract/miotsu/miotsu-params'

/** Execution Profile v1 operations; kept out of the planning surface to stay within file budget. */
export const MIOTSU_OBJECTIVE_METHODS = [
  defineMethod({
    name: 'miotsu.objective.list',
    permission: 'workspace',
    params: MiotsuObjectiveList,
    handler: async (params, ctx) => {
      const p = params ?? {}
      return getMiotsuObjectiveService(ctx.runtime.getOrchestrationDb()).list({
        ...(p.status === undefined ? {} : { status: p.status }),
        ...(p.updatedSince === undefined ? {} : { updatedSince: p.updatedSince }),
        ...(p.includeClosed === undefined ? {} : { includeClosed: p.includeClosed }),
        ...(p.limit === undefined ? {} : { limit: p.limit }),
        ...(p.cursor === undefined ? {} : { cursor: p.cursor }),
        ...selectionOf(p)
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.read',
    permission: 'workspace',
    params: MiotsuObjectiveRead,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(ctx.runtime.getOrchestrationDb()).read({
        objective: params.objective,
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.claim',
    permission: 'workspace',
    params: MiotsuObjectiveClaim,
    handler: async (params, ctx) => {
      const db = ctx.runtime.getOrchestrationDb()
      const result = await getMiotsuObjectiveService(db).claim({
        objective: params.objective,
        branch: params.branch,
        ...(params.executionTarget === undefined
          ? {}
          : { executionTarget: params.executionTarget }),
        ...selectionOf(params)
      })
      if (result.ok) {
        startMiotsuObjectiveStatusScheduler(db)
      }
      return result
    }
  }),
  defineMethod({
    name: 'miotsu.objective.start',
    permission: 'workspace',
    params: MiotsuObjectiveStart,
    handler: async (params, ctx) => {
      const db = ctx.runtime.getOrchestrationDb()
      const result = await getMiotsuObjectiveService(db).start({
        objective: params.objective,
        ...selectionOf(params)
      })
      if (result.ok) {
        startMiotsuObjectiveStatusScheduler(db)
      }
      return result
    }
  }),
  defineMethod({
    name: 'miotsu.objective.status',
    permission: 'workspace',
    params: MiotsuObjectiveStatus,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(ctx.runtime.getOrchestrationDb()).status({
        objective: params.objective,
        state: params.state,
        ...(params.message === undefined ? {} : { message: params.message }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.complete',
    permission: 'workspace',
    params: MiotsuObjectiveComplete,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(ctx.runtime.getOrchestrationDb()).complete({
        objective: params.objective,
        ...(params.receiptIds === undefined ? {} : { receiptIds: params.receiptIds }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.evidence',
    permission: 'workspace',
    params: MiotsuObjectiveEvidence,
    handler: async (params, ctx) => {
      const result = parseMiotsuObjectiveRunResult(params.result)
      if (result === null) {
        return {
          ok: false,
          error: {
            code: 'invalid_request',
            message: 'The run result is not a valid evidence result.'
          }
        }
      }
      return getMiotsuObjectiveService(ctx.runtime.getOrchestrationDb()).evidence({
        objective: params.objective,
        result,
        ...selectionOf(params)
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.cancelClaim',
    permission: 'workspace',
    params: MiotsuObjectiveCancelClaim,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(ctx.runtime.getOrchestrationDb()).cancelClaim({
        objective: params.objective,
        reason: params.reason,
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.sync',
    permission: 'workspace',
    params: MiotsuObjectiveSync,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(ctx.runtime.getOrchestrationDb()).sync({
        objective: params.objective,
        ...selectionOf(params)
      })
  })
]

function selectionOf(params: { installationId?: string; apiOrigin?: string; account?: string }): {
  installationId?: string
  apiOrigin?: string
  account?: string
} {
  return {
    ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
    ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
    ...(params.account === undefined ? {} : { account: params.account })
  }
}
