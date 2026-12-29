import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveExecutionBindingResult,
  MiotsuObjectiveIssueBinding
} from '../../../shared/miotsu/miotsu-objective-types'

export type MiotsuObjectiveKey = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
}>

export function dependenciesReady(
  db: OrchestrationDb,
  key: MiotsuObjectiveKey,
  binding: MiotsuObjectiveIssueBinding
): boolean {
  for (const dependency of binding.dependsOn) {
    const dependencyBinding = db.getMiotsuObjectiveIssueBinding(key, dependency)
    if (dependencyBinding === null || dependencyBinding.gateState !== 'passed') {
      return false
    }
    const dependencyTask = db.tasks.getTask(dependencyBinding.taskId)
    if (dependencyTask?.status !== 'completed') {
      return false
    }
  }
  return true
}

/** Records a control action id durably; false means the id was already used and is a replay. */
export function claimActionKey(
  db: OrchestrationDb,
  key: MiotsuObjectiveKey,
  actionKey: string
): boolean {
  db.adoptMiotsuObjectiveExecutionControl(key)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixed query selects the control row just adopted.
  const row = db.db
    .prepare(
      `SELECT used_action_keys FROM miotsu_objective_execution_controls
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision) as
    | { used_action_keys: string | null }
    | undefined
  let used: string[] = []
  try {
    const raw = row?.used_action_keys
    let parsed: unknown = []
    if (raw !== null && raw !== undefined) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo stored this JSON from its own action ids.
      parsed = JSON.parse(raw) as unknown
    }
    used = Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : []
  } catch {
    used = []
  }
  if (used.includes(actionKey)) {
    return false
  }
  db.db
    .prepare(
      `UPDATE miotsu_objective_execution_controls SET used_action_keys = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .run(
      JSON.stringify([...used, actionKey]),
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision
    )
  return true
}

export function refuseBinding(
  code: Extract<MiotsuObjectiveExecutionBindingResult, { ok: false }>['code'],
  message: string
): Extract<MiotsuObjectiveExecutionBindingResult, { ok: false }> {
  return { ok: false, code, message }
}
