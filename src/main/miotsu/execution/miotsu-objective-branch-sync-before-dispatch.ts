import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

/**
 * Refreshes the objective branch before a worker starts. With prerequisite merges the adapter must
 * prove the fetched base contains each one; without an adapter such a start is refused.
 */
export async function syncBranchBeforeDispatch(
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  binding: MiotsuObjectiveIssueBinding,
  requiredMergeShas: readonly string[]
): Promise<{ ok: true; baseSha: string | null } | { ok: false; message: string }> {
  const sync = ports.syncBranch
  if (sync === undefined) {
    return requiredMergeShas.length === 0
      ? { ok: true, baseSha: null }
      : {
          ok: false,
          message: 'no branch sync adapter can prove the base contains the prerequisite merge.'
        }
  }
  const synced = await sync({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch,
    requiredMergeShas,
    runTests: false
  })
  return synced.ok ? { ok: true, baseSha: synced.baseSha } : { ok: false, message: synced.message }
}
