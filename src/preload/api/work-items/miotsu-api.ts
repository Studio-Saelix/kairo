import type {
  MiotsuConnectArgs,
  MiotsuConnectResult,
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuStatusArgs,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveStatus
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuBuildProject } from '../../../shared/miotsu/miotsu-build-types'
import type {
  MiotsuPushStatus,
  MiotsuPushStatusResult
} from '../../../shared/miotsu/miotsu-push-types'

export type MiotsuObjectiveListArgs = MiotsuSelectionArgs &
  Readonly<{
    status?: MiotsuObjectiveStatus
    updatedSince?: string
    includeClosed?: boolean
    limit?: number
    cursor?: string
    maxPages?: number
    maxItems?: number
  }>

export type MiotsuApi = {
  connect: (args: MiotsuConnectArgs) => Promise<MiotsuConnectResult>
  status: (args?: MiotsuStatusArgs) => Promise<MiotsuStatusResult>
  disconnect: (args?: MiotsuSelectionArgs) => Promise<MiotsuDisconnectResult>
  verify: (args?: MiotsuSelectionArgs) => Promise<MiotsuVerifyResult>
  objectiveList: (args?: MiotsuObjectiveListArgs) => Promise<MiotsuObjectiveListResult>
  objectiveRead: (
    args: MiotsuSelectionArgs & { objective: string }
  ) => Promise<MiotsuObjectiveReadResult>
  pushStatus: () => Promise<MiotsuPushStatusResult>
  buildProjects: () => Promise<readonly MiotsuBuildProject[]>
  onPushStatus: (callback: (status: MiotsuPushStatus) => void) => () => void
}
