import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveExecutionBindingResult,
  MiotsuObjectiveExecutionControl,
  MiotsuObjectiveExecutionSnapshot,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { miotsuObjectiveScopeDigest, planMiotsuObjectiveTasks } from './miotsu-objective-task-graph'

export type MiotsuObjectiveKey = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
}>

export function objectiveBindingKey(
  association: MiotsuObjectiveRunAssociation
): MiotsuObjectiveKey {
  return {
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision
  }
}

/** Binds one started objective revision to its existing Run, adopting every durable mapping. */
export function bindMiotsuObjectiveExecution(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord
): MiotsuObjectiveExecutionBindingResult {
  if (!association.started || association.claimState !== 'started') {
    return refuse('execution_not_started', 'The Miotsu claim has not started.')
  }
  if (
    objective.revision !== association.revision ||
    objective.document.graphVersion !== association.graphVersion
  ) {
    return refuse(
      'execution_controls_cancelled',
      'The objective revision or graph version moved; this Run is retired.'
    )
  }
  const key = objectiveBindingKey(association)
  const control = db.adoptMiotsuObjectiveExecutionControl(key)
  if (control.cancelled) {
    return refuse('execution_controls_cancelled', 'The objective execution was cancelled.')
  }
  const scope = miotsuObjectiveScopeDigest(objective)
  if (control.authorizedScope === null) {
    db.updateMiotsuObjectiveExecutionControl(key, { authorizedScope: scope })
  } else if (control.authorizedScope !== scope) {
    const reason =
      'objective_scope_expanded: the objective scope changed without a new revision; request an amendment before continuing.'
    pauseMiotsuObjectiveExecution(db, association, reason, 'objective_scope_expanded')
    return refuse('objective_scope_expanded', reason)
  }
  const planned = planMiotsuObjectiveTasks(objective, association.branch)
  if (!planned.ok) {
    return refuse(planned.code, planned.message)
  }
  const existing = db.listMiotsuObjectiveIssueBindings(key)
  const existingByIssue = new Map(existing.map((binding) => [binding.issueId, binding]))
  let created = 0
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const taskIds = new Map<number, string>()
    for (const issue of planned.plan.issues) {
      const inherited = existingByIssue.get(issue.issueId)
      if (inherited !== undefined) {
        if (db.getTask(inherited.taskId) === undefined) {
          db.db.exec('ROLLBACK')
          return refuse(
            'objective_dependency_missing',
            `Issue ${issue.issueId} is bound to missing Task ${inherited.taskId}.`
          )
        }
        taskIds.set(issue.issueId, inherited.taskId)
        continue
      }
      const dependencyTaskIds = issue.dependsOn.map((dependency) => {
        const dependencyTaskId = taskIds.get(dependency)
        if (dependencyTaskId === undefined) {
          throw new Error(`Issue ${issue.issueId} was planned before dependency ${dependency}.`)
        }
        return dependencyTaskId
      })
      const task = db.createTask({
        runId: association.runId,
        spec: issue.spec,
        taskTitle: issue.taskTitle,
        displayName: issue.taskTitle,
        deps: dependencyTaskIds
      })
      db.setTaskCompletionGate(task.id, 'pending')
      db.adoptMiotsuObjectiveIssueBinding({
        ...key,
        issueId: issue.issueId,
        issueKind: issue.issueKind,
        runId: association.runId,
        taskId: task.id,
        repository: issue.repository,
        baseBranch: issue.baseBranch,
        allowedPaths: issue.allowedPaths,
        dependsOn: issue.dependsOn
      })
      taskIds.set(issue.issueId, task.id)
      created += 1
    }
    db.db.exec('COMMIT')
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    return refuse(
      'execution_lease_conflict',
      error instanceof Error ? error.message : String(error)
    )
  }
  return {
    ok: true,
    adopted: created === 0,
    snapshot: readMiotsuObjectiveExecutionSnapshot(db, association, objective.document.graphVersion)
  }
}

export function readMiotsuObjectiveExecutionSnapshot(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  graphVersion: string = association.graphVersion,
  control?: MiotsuObjectiveExecutionControl
): MiotsuObjectiveExecutionSnapshot {
  const snapshot = db.getMiotsuObjectiveExecutionSnapshot({
    ...objectiveBindingKey(association),
    runId: association.runId,
    graphVersion
  })
  return control === undefined ? snapshot : { ...snapshot, control }
}

export function pauseMiotsuObjectiveExecution(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  reason: string,
  actionKey: string = reason
): MiotsuObjectiveExecutionSnapshot {
  const control = db.updateMiotsuObjectiveExecutionControl(objectiveBindingKey(association), {
    paused: true,
    pauseReason: reason,
    lastActionKey: actionKey,
    outcome: 'blocked',
    outcomeReason: reason
  })
  return readMiotsuObjectiveExecutionSnapshot(db, association, association.graphVersion, control)
}

export function resumeMiotsuObjectiveExecution(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  actionKey = 'resume'
): MiotsuObjectiveExecutionSnapshot | null {
  const current = db.getMiotsuObjectiveExecutionControl(objectiveBindingKey(association))
  if (current === null || current.cancelled) {
    return current === null
      ? null
      : readMiotsuObjectiveExecutionSnapshot(db, association, association.graphVersion, current)
  }
  if (!current.paused && current.lastActionKey === actionKey) {
    return readMiotsuObjectiveExecutionSnapshot(db, association, association.graphVersion, current)
  }
  const control = db.updateMiotsuObjectiveExecutionControl(objectiveBindingKey(association), {
    paused: false,
    pauseReason: null,
    lastActionKey: actionKey,
    ...(current.outcome === 'completed' ? {} : { outcome: 'running' as const, outcomeReason: null })
  })
  return readMiotsuObjectiveExecutionSnapshot(db, association, association.graphVersion, control)
}

export function cancelMiotsuObjectiveExecution(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  reason: string,
  actionKey: string = reason
): MiotsuObjectiveExecutionSnapshot {
  const current = db.getMiotsuObjectiveExecutionControl(objectiveBindingKey(association))
  if (current?.cancelled === true) {
    return readMiotsuObjectiveExecutionSnapshot(db, association, association.graphVersion, current)
  }
  const control = db.updateMiotsuObjectiveExecutionControl(objectiveBindingKey(association), {
    cancelled: true,
    paused: true,
    cancelReason: reason,
    pauseReason: reason,
    lastActionKey: actionKey,
    outcome: 'cancelled',
    outcomeReason: reason
  })
  return readMiotsuObjectiveExecutionSnapshot(db, association, association.graphVersion, control)
}

export function retryMiotsuObjectiveExecutionTask(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  issueId: number,
  actionKey = `retry:${issueId}`
): MiotsuObjectiveExecutionSnapshot | null {
  const key = objectiveBindingKey(association)
  const control = db.getMiotsuObjectiveExecutionControl(key)
  if (control?.cancelled === true) {
    return readMiotsuObjectiveExecutionSnapshot(db, association, association.graphVersion, control)
  }
  const binding = db.getMiotsuObjectiveIssueBinding(key, issueId)
  if (binding === null) {
    return null
  }
  const task = db.getTask(binding.taskId)
  if (task === undefined || (task.status !== 'failed' && task.status !== 'blocked')) {
    return readMiotsuObjectiveExecutionSnapshot(
      db,
      association,
      association.graphVersion,
      control ?? undefined
    )
  }
  const status = dependenciesReady(db, key, binding) ? 'ready' : 'pending'
  db.db.exec('BEGIN IMMEDIATE')
  try {
    db.reopenTask(task.id, status)
    db.setTaskCompletionGate(task.id, 'pending')
    db.incrementMiotsuObjectiveIssueAttempt(key, issueId)
    db.setMiotsuObjectiveIssuePaused(key, issueId, false)
    db.updateMiotsuObjectiveExecutionControl(key, {
      lastActionKey: actionKey,
      ...(control?.outcome === 'blocked'
        ? { outcome: 'running' as const, outcomeReason: null }
        : {})
    })
    db.db.exec('COMMIT')
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    throw error
  }
  return readMiotsuObjectiveExecutionSnapshot(db, association)
}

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
    const dependencyTask = db.getTask(dependencyBinding.taskId)
    if (dependencyTask?.status !== 'completed') {
      return false
    }
  }
  return true
}

function refuse(
  code: Extract<MiotsuObjectiveExecutionBindingResult, { ok: false }>['code'],
  message: string
): Extract<MiotsuObjectiveExecutionBindingResult, { ok: false }> {
  return { ok: false, code, message }
}
