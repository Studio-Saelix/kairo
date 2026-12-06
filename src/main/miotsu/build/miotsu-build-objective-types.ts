import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRepository
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushObjectiveFrameStatus } from '../../../shared/miotsu/miotsu-push-types'
import type {
  MiotsuBuildEnginePorts,
  MiotsuBuildLocalRepo,
  MiotsuBuildSettings
} from './miotsu-build-ports'
import type { MiotsuBuildRecord, MiotsuBuildStore } from './miotsu-build-store'
import type { MiotsuBuildRepoOrigin } from './miotsu-build-repository-map'

export type MiotsuBuildConnection = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

export type ObjectiveJob = Readonly<{
  kind: 'objective'
  connection: MiotsuBuildConnection
  deliveryId: string
  objectiveId: string
  revision: number
  repository: string | null
  target: string | null
  status: MiotsuPushObjectiveFrameStatus
  resume: boolean
}>

export type PreviousBuildRecord = Readonly<{
  branch?: string | null
  repoId?: string | null
  workspaceId?: string | null
  runId?: string | null
  claimId?: string | null
}> | null

export type MiotsuBuildEngineContext = Readonly<{
  store: MiotsuBuildStore
  ports: MiotsuBuildEnginePorts
  put: (
    connection: MiotsuBuildConnection,
    record: Omit<MiotsuBuildRecord, 'connectionKey' | 'updatedAt'>
  ) => Promise<void>
  block: (
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number,
    reason: string,
    previous: PreviousBuildRecord
  ) => Promise<void>
  finish: (
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number,
    previous: PreviousBuildRecord
  ) => Promise<void>
}>

export type ObjectiveBuildPlan = Readonly<{
  settings: MiotsuBuildSettings
  objective: MiotsuObjectiveRecord
  repository: MiotsuObjectiveRepository
  repo: MiotsuBuildLocalRepo
  names: Readonly<{ seed: string; displayName: string }>
  branch: string
  origin: MiotsuBuildRepoOrigin
}>
