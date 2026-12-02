import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveDispatchCallerWorktreeId } from '../../orchestration-caller-workspace'
import { refuseUnmatchedWorkerSelector } from './worker-start-selector-refusal'

/** The coordinator's workspace, or the explicit one an objective's system launch already selected. */
export function resolveStartWorktreeId(
  runtime: OrcaRuntimeService,
  params: { from: string; worktree?: string },
  callerSession: OrchestrationEntryCaller | undefined
): Promise<string> {
  if (params.from.startsWith('objective:')) {
    return Promise.resolve(params.worktree?.startsWith('id:') ? params.worktree.slice(3) : '')
  }
  return refuseUnmatchedWorkerSelector({ flag: '--from', value: params.from }, () =>
    resolveDispatchCallerWorktreeId(runtime, params.from, callerSession)
  )
}
