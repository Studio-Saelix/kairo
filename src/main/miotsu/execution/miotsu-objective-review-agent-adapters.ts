import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { workerStartOptionsAgent } from '../../runtime/orchestration/workers/launch/worker-launch-observation'
import {
  agentCommandOverrideDetectionOptions,
  detectInstalledAgents
} from '../../preflight/installed-agent-detection'
import {
  selectObjectiveReviewAgent,
  type ObjectiveReviewAgentSelection
} from './miotsu-objective-reviewer-selection'

/** The agent that implemented the change; a review must run under a different one. */
export function implementationAgentOf(
  db: OrchestrationDb,
  implementationTaskId: string | undefined
): string | null {
  if (implementationTaskId === undefined) {
    return null
  }
  const dispatch = db.dispatches.getDispatchContext(implementationTaskId)
  const options =
    dispatch === undefined
      ? undefined
      : db.workerDispatches.getWorkerDispatch(dispatch.id)?.start_options
  return options === undefined ? null : workerStartOptionsAgent(options)
}

/** Refuses before dispatch when the configured reviewer cannot run, rather than after the work. */
export async function selectConfiguredReviewAgent(
  settings: ReturnType<OrcaRuntimeService['parts']['host']['getClientSettings']>,
  implementationAgent: string | null
): Promise<ObjectiveReviewAgentSelection> {
  const installed = await detectInstalledAgents(
    undefined,
    agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
  )
  return selectObjectiveReviewAgent({
    configured: settings.objectiveReviewerAgent,
    installed,
    disabled: settings.disabledTuiAgents ?? [],
    implementationAgent
  })
}
