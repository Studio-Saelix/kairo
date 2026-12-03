import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveKey } from './miotsu-objective-execution-actions'
import { isSha } from './miotsu-objective-receipt-values'

export type MiotsuObjectivePrerequisiteMerges =
  | { ok: true; mergeShas: readonly string[] }
  | { ok: false; message: string }

/**
 * A dependent is eligible only when every prerequisite gate passed and, for merged code, its
 * recorded merge commit exists. The base must additionally contain those commits (checked on sync).
 */
export function readPrerequisiteMerges(
  db: OrchestrationDb,
  key: MiotsuObjectiveKey,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding
): MiotsuObjectivePrerequisiteMerges {
  const mergeShas: string[] = []
  for (const dependency of binding.dependsOn) {
    const dependencyBinding = db.getMiotsuObjectiveIssueBinding(key, dependency)
    if (dependencyBinding === null || dependencyBinding.gateState !== 'passed') {
      return {
        ok: false,
        message: `Issue ${binding.issueId} waits for the completion gate of issue ${dependency}.`
      }
    }
    if (dependencyBinding.issueKind !== 'code' || !objective.merge.authorized) {
      continue
    }
    const mergeSha = db.getMiotsuObjectiveIssueEvidence(key, dependency)?.evidence?.merge?.mergeSha
    if (!isSha(mergeSha)) {
      return {
        ok: false,
        message: `Issue ${binding.issueId} waits for the recorded merge of issue ${dependency}.`
      }
    }
    mergeShas.push(mergeSha)
  }
  return { ok: true, mergeShas }
}
