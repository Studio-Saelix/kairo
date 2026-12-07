import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuPushHealthState,
  MiotsuPushResetListResult,
  MiotsuPushResetReadResult
} from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuPushOpenResult } from './miotsu-push-api'
import type { MiotsuPushStore } from './miotsu-push-store'

export type MiotsuPushStreamHealth = Readonly<{
  state: MiotsuPushHealthState
  message: string | null
  cursor: string | null
  lastEventAt: string | null
}>

export type MiotsuPushStreamDeps = Readonly<{
  store: MiotsuPushStore
  connection: MiotsuStoredConnection
  deliveryId: string
  open: (input: { cursor: string | null; signal: AbortSignal }) => Promise<MiotsuPushOpenResult>
  listReset: (input: {
    deliveryId: string
    updatedSince: string
  }) => Promise<MiotsuPushResetListResult>
  readReset: (objectiveId: string) => Promise<MiotsuPushResetReadResult>
  onHealth: (health: MiotsuPushStreamHealth) => void
  onFrameApplied?: () => void
  /** The loop has returned: final error, stop, or an unrecoverable failure. */
  onFinished?: () => void
  now?: () => number
  random?: () => number
  /** Test seam; production waits on a real timer. */
  sleep?: (ms: number) => Promise<void>
  /** Test seam; production always derives it from the server's heartbeat. */
  heartbeatTimeoutOverrideMs?: number
}>
