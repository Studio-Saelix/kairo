import type { MiotsuObjectiveExecutionTarget } from './miotsu-objective-types'

/** A pre-request claim intention; promoting it creates the durable Run only for the winner. */
export type MiotsuObjectiveClaimIntent = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
  graphVersion: string
  executionRef: string
  claimKey: string
  branch: string
  repository: string
  baseBranch: string
  executionTarget: MiotsuObjectiveExecutionTarget
  credentialFingerprint: string
  state: 'pending' | 'committed' | 'abandoned'
  runId: string | null
  createdAt: string
  updatedAt: string
}>
