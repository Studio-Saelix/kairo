import type {
  MiotsuObjectiveListFilters,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { listMiotsuObjectivesApi, readMiotsuObjectiveApi } from './miotsu-objective-api'
import {
  identityOf,
  invalidResponse,
  markFailureByIdentity,
  openMiotsuObjective,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

export async function listObjectives(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & MiotsuObjectiveListFilters
): Promise<MiotsuObjectiveListResult> {
  const opened = await openMiotsuObjective(runtime, args, 'read')
  if (!opened.ok) {
    return opened
  }
  const result = await listMiotsuObjectivesApi(opened.access, args)
  if (!result.ok) {
    return result
  }
  return { ok: true, page: result.page, connection: identityOf(opened.connection) }
}

export async function readObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string }
): Promise<MiotsuObjectiveReadResult> {
  const opened = await openMiotsuObjective(runtime, args, 'read')
  if (!opened.ok) {
    return opened
  }
  const result = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!result.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, result.error)
  }
  return {
    ok: true,
    objective: result.objective,
    etagVersion: result.etagVersion,
    connection: identityOf(opened.connection)
  }
}

export { invalidResponse }
