import type {
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { claimRevision } from './miotsu-objective-claim-submit'
import { checkObjectiveTransitionCapability } from './miotsu-objective-issue-transition'
export { progressedClaimState } from './miotsu-objective-claim-intent-operations'
export {
  acquireOwnerLease,
  revokeForCredentialChange,
  startObjective
} from './miotsu-objective-start-operations'
import {
  markFailureByIdentity,
  markOpenFailure,
  openMiotsuObjective,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

/** Claims a revision and adopts its one Kairo Run. It never starts work. REQ-214/REQ-249. */
export async function claimObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & {
    objective: string
    branch: string
    repository?: string
    executionTarget?: 'interactive' | 'ci'
    expectedRevision?: number
    expectedGraphVersion?: string
  }
): Promise<MiotsuObjectiveClaimResult> {
  const opened = await openMiotsuObjective(runtime, args, 'claim')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error)
  }
  const transition = checkObjectiveTransitionCapability({
    scopes: opened.connection.scopes,
    planningProfilePresent:
      opened.connection.manifest.profiles?.some((profile) => profile.id === 'planning') ?? false
  })
  if (!transition.ok) {
    return {
      ok: false,
      error: {
        code: 'unsupported_capability',
        message: transition.message,
        detail: transition.code
      }
    }
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  return claimRevision(runtime, opened, args, read, 0)
}
