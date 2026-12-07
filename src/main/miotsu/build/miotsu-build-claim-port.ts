import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuBuildClaimResult, MiotsuBuildSelection } from './miotsu-build-ports'

type ClaimService = Readonly<{
  claim: (input: {
    installationId: string
    apiOrigin: string
    account: string
    objective: string
    branch: string
    repository?: string
    executionTarget?: 'interactive' | 'ci'
    expectedRevision?: number
    expectedGraphVersion?: string
  }) => Promise<
    | { ok: true; association: MiotsuObjectiveRunAssociation; claimId: string }
    | { ok: false; error: { message: string } }
  >
}>

/** The production claim adapter; the expected revision and graph are part of the claim barrier. */
export async function claimThroughService(
  service: ClaimService,
  input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    branch: string
    repositoryRef: string
    expectedRevision: number
    expectedGraphVersion: string
  }
): Promise<MiotsuBuildClaimResult> {
  const result = await service.claim({
    ...input.selection,
    objective: input.objectiveId,
    branch: input.branch,
    repository: input.repositoryRef,
    executionTarget: 'interactive',
    expectedRevision: input.expectedRevision,
    expectedGraphVersion: input.expectedGraphVersion
  })
  return result.ok
    ? {
        ok: true,
        runId: result.association.runId,
        claimId: result.claimId,
        branch: result.association.branch,
        revision: result.association.revision,
        graphVersion: result.association.graphVersion
      }
    : { ok: false, message: result.error.message }
}
