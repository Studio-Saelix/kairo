import { defineMethod } from '../../../core'
import { miotsuSelectionOf as selectionOf } from './miotsu-selection'
import type { RpcContext } from '../../../core'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import {
  getMiotsuObjectiveService,
  startMiotsuObjectiveStatusScheduler
} from '../../../../../miotsu/execution/miotsu-objective-scheduler'
import {
  MiotsuObjectiveCancelClaim,
  MiotsuObjectiveClaim,
  MiotsuObjectiveComplete,
  MiotsuObjectiveEvidence,
  MiotsuObjectiveFail,
  MiotsuObjectiveList,
  MiotsuObjectivePause,
  MiotsuObjectiveRead,
  MiotsuObjectiveRelease,
  MiotsuObjectiveResume,
  MiotsuObjectiveRetryTask,
  MiotsuObjectiveStart,
  MiotsuObjectiveStatus,
  MiotsuObjectiveSync
} from '../../../../../../shared/rpc-contract/miotsu/miotsu-params'

/** Execution Profile v1 operations; kept out of the planning surface to stay within file budget. */
export const MIOTSU_OBJECTIVE_METHODS = [
  defineMethod({
    name: 'miotsu.objective.list',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveList,
    handler: async (params, ctx) => {
      const p = params ?? {}
      return getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).list({
        ...(p.status === undefined ? {} : { status: p.status }),
        ...(p.updatedSince === undefined ? {} : { updatedSince: p.updatedSince }),
        ...(p.includeClosed === undefined ? {} : { includeClosed: p.includeClosed }),
        ...(p.limit === undefined ? {} : { limit: p.limit }),
        ...(p.cursor === undefined ? {} : { cursor: p.cursor }),
        ...(p.maxPages === undefined ? {} : { maxPages: p.maxPages }),
        ...(p.maxItems === undefined ? {} : { maxItems: p.maxItems }),
        ...selectionOf(p)
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.read',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveRead,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).read({
        objective: params.objective,
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.claim',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveClaim,
    handler: async (params, ctx) => {
      const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
      const result = await getMiotsuObjectiveService(db, ctx.runtime).claim({
        objective: params.objective,
        branch: params.branch,
        ...(params.repository === undefined ? {} : { repository: params.repository }),
        ...(params.executionTarget === undefined
          ? {}
          : { executionTarget: params.executionTarget }),
        ...selectionOf(params)
      })
      if (result.ok) {
        startMiotsuObjectiveStatusScheduler(db, undefined, ctx.runtime)
      }
      return result
    }
  }),
  defineMethod({
    name: 'miotsu.objective.start',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveStart,
    handler: async (params, ctx) => {
      const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
      const result = await getMiotsuObjectiveService(db, ctx.runtime).start({
        objective: params.objective,
        ...(params.runId === undefined ? {} : { runId: params.runId }),
        ...selectionOf(params)
      })
      if (result.ok) {
        startMiotsuObjectiveStatusScheduler(db, undefined, ctx.runtime)
      }
      return result
    }
  }),
  defineMethod({
    name: 'miotsu.objective.status',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveStatus,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).status({
        objective: params.objective,
        runId: params.runId,
        state: params.state,
        ...(params.message === undefined ? {} : { message: params.message }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.complete',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveComplete,
    handler: async (params, ctx) => {
      const refused = operatorOnly(ctx)
      if (refused !== null) {
        return refused
      }
      return getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).complete({
        objective: params.objective,
        runId: params.runId,
        ...(params.receiptIds === undefined ? {} : { receiptIds: params.receiptIds }),
        ...selectionOf(params)
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.evidence',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveEvidence,
    handler: async (params, ctx) => {
      const refused = operatorOnly(ctx)
      if (refused !== null) {
        return refused
      }
      return getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).evidence({
        objective: params.objective,
        runId: params.runId,
        issueId: params.issueId,
        ...(params.taskId === undefined ? {} : { taskId: params.taskId }),
        ...selectionOf(params)
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.pause',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectivePause,
    handler: async (params, ctx) => {
      const refused = operatorOnly(ctx)
      if (refused !== null) {
        return refused
      }
      return getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).pauseExecution({
        objective: params.objective,
        runId: params.runId,
        reason: params.reason,
        ...(params.actionKey === undefined ? {} : { actionKey: params.actionKey })
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.resume',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveResume,
    handler: async (params, ctx) => {
      const refused = operatorOnly(ctx)
      if (refused !== null) {
        return refused
      }
      return getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).resumeExecution({
        objective: params.objective,
        runId: params.runId,
        ...(params.actionKey === undefined ? {} : { actionKey: params.actionKey })
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.retryTask',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveRetryTask,
    handler: async (params, ctx) => {
      const refused = operatorOnly(ctx)
      if (refused !== null) {
        return refused
      }
      return getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).retryExecutionTask({
        objective: params.objective,
        runId: params.runId,
        issueId: params.issueId,
        ...(params.actionKey === undefined ? {} : { actionKey: params.actionKey })
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.cancelClaim',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveCancelClaim,
    handler: async (params, ctx) => {
      const refused = operatorOnly(ctx)
      if (refused !== null) {
        return refused
      }
      return getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).cancelExecution({
        objective: params.objective,
        runId: params.runId,
        reason: params.reason,
        ...(params.actionKey === undefined ? {} : { actionKey: params.actionKey }),
        ...selectionOf(params)
      })
    }
  }),
  defineMethod({
    name: 'miotsu.objective.release',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveRelease,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).release({
        objective: params.objective,
        runId: params.runId,
        reason: params.reason,
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.fail',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveFail,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).fail({
        objective: params.objective,
        runId: params.runId,
        reason: params.reason,
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.objective.sync',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuObjectiveSync,
    handler: async (params, ctx) =>
      getMiotsuObjectiveService(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        ctx.runtime
      ).sync({
        objective: params.objective,
        ...(params.runId === undefined ? {} : { runId: params.runId }),
        ...selectionOf(params)
      })
  })
]

/** A worker agent may report work, but only the operator may complete, evidence or control a Run. */
function operatorOnly(ctx: RpcContext): {
  ok: false
  error: { code: 'insufficient_scope'; message: string; detail: string }
} | null {
  if (!isAgentRpcCaller(ctx.caller)) {
    return null
  }
  return {
    ok: false,
    error: {
      code: 'insufficient_scope',
      message: 'Only the operator who owns this Run may complete it or change its controls.',
      detail: 'operator_required'
    }
  }
}
