import type Database from '../../../../sqlite/sync-database'
import { OrchestrationError } from '../../orchestration-error'

export type ObjectiveTaskAdmissionMode = 'start' | 'retry'

type BindingRow = {
  installation_id: string
  api_origin: string
  account: string
  objective_id: string
  revision: number
  issue_id: number
  run_id: string
  task_id: string
  gate_state: string
  paused: number
  depends_on: string
}

type RunRow = {
  revision: number
  started: number
  claim_state: string | null
  connection_state: string
  execution_owner_id: string | null
}

/**
 * Every local, direct, retry and remote start passes this check inside its admitting transaction.
 * A paused, cancelled or superseded objective, a foreign owner, a changed scope or an unmet
 * prerequisite gate makes the Task inadmissible.
 */
export function assertObjectiveTaskAdmissible(
  db: Readonly<{ db: Database.Database }>,
  taskId: string,
  mode: ObjectiveTaskAdmissionMode
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
  const binding = db.db
    .prepare(
      `SELECT installation_id, api_origin, account, objective_id, revision, issue_id, run_id,
              task_id, gate_state, paused, depends_on
       FROM miotsu_objective_issue_bindings WHERE task_id = ?`
    )
    .get(taskId) as BindingRow | undefined
  if (binding === undefined) {
    return
  }
  refuse(
    binding,
    'objective_binding_gate',
    binding.gate_state === 'passed' || (mode === 'start' && binding.gate_state !== 'pending'),
    `Task ${taskId} belongs to issue ${binding.issue_id}, whose completion gate is ${binding.gate_state}.`
  )
  refuse(
    binding,
    'objective_binding_paused',
    binding.paused !== 0,
    `Issue ${binding.issue_id} is paused; it cannot start or retry.`
  )
  const key = {
    installationId: binding.installation_id,
    apiOrigin: binding.api_origin,
    account: binding.account,
    objectiveId: binding.objective_id,
    revision: binding.revision
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
  const control = db.db
    .prepare(
      `SELECT paused, cancelled, pause_reason, authorized_scope
       FROM miotsu_objective_execution_controls
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision) as
    | {
        paused: number
        cancelled: number
        pause_reason: string | null
        authorized_scope: string | null
      }
    | undefined
  refuse(
    binding,
    'objective_execution_cancelled',
    control?.cancelled === 1,
    `The objective execution for issue ${binding.issue_id} was cancelled.`
  )
  refuse(
    binding,
    'objective_execution_paused',
    control?.paused === 1,
    control?.pause_reason ?? `The objective execution for issue ${binding.issue_id} is paused.`
  )
  refuse(
    binding,
    'objective_scope_missing',
    control?.authorized_scope == null,
    `The objective execution for issue ${binding.issue_id} has no authorized scope.`
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
  const run = db.db
    .prepare(
      `SELECT revision, started, claim_state, connection_state, execution_owner_id
       FROM miotsu_objective_runs WHERE run_id = ?`
    )
    .get(binding.run_id) as RunRow | undefined
  refuse(
    binding,
    'objective_run_missing',
    run === undefined,
    `Run ${binding.run_id} is not the objective's association.`
  )
  if (run === undefined) {
    return
  }
  refuse(
    binding,
    'objective_superseded',
    run.started === 0 || run.claim_state !== 'started' || run.connection_state === 'retired',
    `Run ${binding.run_id} no longer holds a started claim for issue ${binding.issue_id}.`
  )
  refuse(
    binding,
    'objective_superseded',
    run.revision !== binding.revision,
    `Issue ${binding.issue_id} belongs to a superseded revision.`
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
  const latest = db.db
    .prepare(
      `SELECT MAX(revision) AS revision FROM miotsu_objective_runs
       WHERE installation_id = ? AND api_origin = ? AND account = ? AND objective_id = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId) as {
    revision: number | null
  }
  refuse(
    binding,
    'objective_superseded',
    latest.revision !== null && latest.revision !== binding.revision,
    `Objective ${binding.objective_id} advanced past revision ${binding.revision}.`
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
  const lease = db.db
    .prepare(
      `SELECT owner_run_id, expires_at FROM miotsu_objective_leases
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision) as
    | { owner_run_id: string; expires_at: number }
    | undefined
  refuse(
    binding,
    'objective_owner_missing',
    lease === undefined ||
      lease.expires_at <= Date.now() ||
      (run.execution_owner_id !== null && lease.owner_run_id !== run.execution_owner_id),
    `No live local execution owner holds issue ${binding.issue_id}.`
  )
  if (mode === 'retry') {
    return
  }
  for (const dependencyId of readNumbers(binding.depends_on)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
    const dependency = db.db
      .prepare(
        `SELECT task_id, gate_state FROM miotsu_objective_issue_bindings
         WHERE installation_id = ? AND api_origin = ? AND account = ?
           AND objective_id = ? AND revision = ? AND issue_id = ?`
      )
      .get(
        key.installationId,
        key.apiOrigin,
        key.account,
        key.objectiveId,
        key.revision,
        dependencyId
      ) as { task_id: string; gate_state: string } | undefined
    refuse(
      binding,
      'objective_dependency_pending',
      dependency === undefined || dependency.gate_state !== 'passed',
      `Issue ${binding.issue_id} waits for the completion gate of issue ${dependencyId}.`
    )
    if (dependency === undefined) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
    const dependencyTask = db.db
      .prepare('SELECT status FROM tasks WHERE id = ?')
      .get(dependency.task_id) as { status: string } | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by this fixed query.
    const dependencyGate = db.db
      .prepare('SELECT gate_state FROM task_completion_gates WHERE task_id = ?')
      .get(dependency.task_id) as { gate_state: string } | undefined
    refuse(
      binding,
      'objective_dependency_pending',
      dependencyTask?.status !== 'completed' || dependencyGate?.gate_state !== 'passed',
      `Issue ${binding.issue_id} waits for the verified Task of issue ${dependencyId}.`
    )
  }
}

function refuse(binding: BindingRow, code: string, condition: boolean, message: string): void {
  if (condition) {
    throw new OrchestrationError('task_not_startable', message, {
      taskId: binding.task_id,
      issueId: binding.issue_id,
      objectiveId: binding.objective_id,
      revision: binding.revision,
      reason: code
    })
  }
}

function readNumbers(value: string): number[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'number') ? parsed : []
  } catch {
    return []
  }
}
