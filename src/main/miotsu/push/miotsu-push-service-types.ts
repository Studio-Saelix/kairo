import type { Bot } from '../../../shared/bot-types'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import type { MiotsuPushStore } from './miotsu-push-store'
import type {
  MiotsuPushResetListResult,
  MiotsuPushResetReadResult
} from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import type { MiotsuPushOpenResult, registerMiotsuConsumer } from './miotsu-push-api'
import type { MiotsuPushStreamClient } from './miotsu-objective-stream'
import type { MiotsuBuildEngine } from '../build/miotsu-build-engine'

export type MiotsuPushBuildEngine = Pick<
  MiotsuBuildEngine,
  'enqueueFrame' | 'enqueueObjective' | 'resume' | 'statuses' | 'stopRunningBuilds'
>

export type MiotsuPushOpenInput = Readonly<{ cursor: string | null; signal: AbortSignal }>

export type MiotsuPushApi = Readonly<{
  register: (
    access: MiotsuReaderAccess,
    registration: Parameters<typeof registerMiotsuConsumer>[1]
  ) => ReturnType<typeof registerMiotsuConsumer>
  open: (
    access: MiotsuReaderAccess,
    input: MiotsuPushOpenInput & { deliveryId: string }
  ) => Promise<MiotsuPushOpenResult>
  listReset: (
    access: MiotsuReaderAccess,
    input: { deliveryId: string; updatedSince: string }
  ) => Promise<MiotsuPushResetListResult>
  readReset: (access: MiotsuReaderAccess, objectiveId: string) => Promise<MiotsuPushResetReadResult>
}>

export type ActiveStream = {
  key: string
  client: MiotsuPushStreamClient
  connection: MiotsuStoredConnection
}

export type ConnectionPick =
  | { kind: 'none' }
  | { kind: 'one'; connection: MiotsuStoredConnection }
  | { kind: 'ambiguous'; connections: readonly MiotsuStoredConnection[] }

export type MiotsuPushServiceDeps = Readonly<{
  credentialStore: Pick<MiotsuCredentialStore, 'listConnections' | 'readToken'>
  pushStore: MiotsuPushStore
  getBots: () => readonly Pick<Bot, 'id' | 'name' | 'agent'>[]
  getMachineName: () => string
  api?: Partial<MiotsuPushApi>
  now?: () => number
  random?: () => number
  sleep?: (ms: number) => Promise<void>
  heartbeatTimeoutOverrideMs?: number
  buildEngine?: MiotsuPushBuildEngine
}>
