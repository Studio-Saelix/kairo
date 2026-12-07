import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  connectionMatches,
  credentialFingerprint,
  latestAssociation,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

type ClaimKey = Parameters<MiotsuObjectiveRuntime['db']['getMiotsuObjectiveRun']>[0]

/** Reuse rules that must hold before a claim intent is created for one revision. */
export function readClaimPrerequisites(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  args: MiotsuObjectiveSelection & { objective: string },
  objective: MiotsuObjectiveRecord
):
  | {
      ok: true
      fingerprint: string
      key: ClaimKey
      existing: MiotsuObjectiveRunAssociation | null
    }
  | {
      ok: false
      code: 'objective_state'
      message: string
      detail: 'connection_mismatch' | 'revision_superseded' | 'graph_changed'
    } {
  const fingerprint = credentialFingerprint(opened.access)
  const key: ClaimKey = {
    installationId: opened.connection.installationId,
    apiOrigin: opened.connection.apiOrigin,
    account: opened.connection.account,
    objectiveId: objective.objectiveId,
    revision: objective.revision
  }
  const pending = runtime.db.getMiotsuObjectiveClaimIntent({
    ...key,
    graphVersion: objective.document.graphVersion
  })
  if (pending?.state === 'pending' && pending.credentialFingerprint !== fingerprint) {
    return {
      ok: false,
      code: 'objective_state',
      message:
        'A pending claim intent belongs to a different Miotsu credential; it will not be reused.',
      detail: 'connection_mismatch'
    }
  }
  const latest = latestAssociation(runtime.db, opened.connection, args.objective)
  if (latest !== null && latest.revision > objective.revision) {
    return {
      ok: false,
      code: 'objective_state',
      message: 'Kairo holds a newer revision for this objective; re-read before claiming.',
      detail: 'revision_superseded'
    }
  }
  const existing = runtime.db.getMiotsuObjectiveRun(key)
  if (existing !== null && !connectionMatches(existing, opened.connection, opened.access)) {
    return {
      ok: false,
      code: 'objective_state',
      message:
        'This revision belongs to a different connection or credential; it will not be reused.',
      detail: 'connection_mismatch'
    }
  }
  if (existing !== null && existing.graphVersion !== objective.document.graphVersion) {
    return {
      ok: false,
      code: 'objective_state',
      message:
        'The graph version changed without a new revision; this Run will not claim it again.',
      detail: 'graph_changed'
    }
  }
  return { ok: true, fingerprint, key, existing }
}
