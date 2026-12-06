import type { MiotsuCredentialError } from './miotsu-credential-types'
import type { MiotsuObjectiveRepository, MiotsuObjectiveStatus } from './miotsu-objective-types'
import type { MiotsuBuildStatus } from './miotsu-build-types'

/** `profiles/execution-v1/02-capabilities.md`: optional push capability. REQ-251. */
export const MIOTSU_PUSH_CAPABILITY = 'objectives.push'

/** The only push feature v1 defines. */
export const MIOTSU_PUSH_FEATURE = 'objectives.push.v1'

/** A delivery name is operator text, never a hostname, address or path. */
export const MIOTSU_PUSH_DISPLAY_NAME_MAX_LENGTH = 100

/** Used until the operator sets a machine name; stable and address-free. */
export const MIOTSU_PUSH_DEFAULT_DISPLAY_NAME = 'Kairo desktop'

export const MIOTSU_PUSH_DEFAULT_HEARTBEAT_MS = 10_000
export const MIOTSU_PUSH_MIN_HEARTBEAT_MS = 5_000
export const MIOTSU_PUSH_MAX_HEARTBEAT_MS = 30_000
export const MIOTSU_PUSH_MAX_FRAME_BYTES = 64 * 1024
export const MIOTSU_PUSH_MAX_BOTS = 50

export type MiotsuPushBot = Readonly<{
  id: string
  name: string
  agent?: string
  specialty?: string
}>

export type MiotsuPushRegistration = Readonly<{
  deliveryId: string
  displayName: string
  bots: readonly MiotsuPushBot[]
  features: readonly string[]
  cursor?: string
}>

export type MiotsuPushRegistrationRecord = Readonly<{
  deliveryId: string
  principalId: string
  displayName: string
  bots: readonly MiotsuPushBot[]
  features: readonly string[]
  lastSeenAt: string
  lastCursor: string
  registeredAt: string
}>

export type MiotsuPushRegistrationResult =
  | { ok: true; record: MiotsuPushRegistrationRecord }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuPushFrameType = 'ready' | 'objective' | 'cancel' | 'reset'

export type MiotsuPushReadyFrame = Readonly<{
  type: 'ready'
  cursor: string
  deliveryId: string
  serverNow: string
  heartbeatMs: number
  retentionSeconds: number
}>

export type MiotsuPushObjectiveFrameStatus = Exclude<MiotsuObjectiveStatus, 'cancelled'>

export type MiotsuPushObjectiveFrame = Readonly<{
  type: 'objective'
  cursor: string
  deliveryId: string
  objectiveId: string
  revision: number
  graphVersion: string
  status: MiotsuPushObjectiveFrameStatus
  target?: string
  repository?: string
  baseBranch?: string
  issueRefs?: readonly number[]
}>

export type MiotsuPushCancelFrame = Readonly<{
  type: 'cancel'
  cursor: string
  objectiveId: string
  revision: number
  cancelledAt: string
}>

export type MiotsuPushResetFrame = Readonly<{
  type: 'reset'
  cursor: string
  reason: 'cursor_expired'
  retentionSeconds: number
}>

export type MiotsuPushFrame =
  | MiotsuPushReadyFrame
  | MiotsuPushObjectiveFrame
  | MiotsuPushCancelFrame
  | MiotsuPushResetFrame

/** What the stream recorded for one objective. It is display state, not execution state. */
export type MiotsuPushReceivedObjective = Readonly<{
  objectiveId: string
  revision: number
  status: MiotsuObjectiveStatus
  graphVersion: string
  /** The delivery the frame was addressed to, when the frame or record carried it. */
  deliveryId?: string
  /** The delivery display name the server reported, when it reports one. */
  deliveryName?: string
  target: string | null
  repository: string | null
  baseBranch: string | null
  issueRefs: readonly number[]
  source: 'stream' | 'reset'
  receivedAt: string
  cancelledAt: string | null
}>

export type MiotsuPushHealthState =
  | 'disabled'
  | 'unavailable'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'stopped'

export type MiotsuPushConnectionIdentity = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

/** Renderer-visible health. It never carries a token, a local path or a hostname. */
export type MiotsuPushStatus = Readonly<{
  deliveryId: string
  displayName: string
  state: MiotsuPushHealthState
  connection: MiotsuPushConnectionIdentity | null
  message: string | null
  cursor: string | null
  lastEventAt: string | null
  lastRegisteredAt: string | null
  received: readonly MiotsuPushReceivedObjective[]
  /** The build engine's state for objectives it owns; absent when no engine runs. */
  builds: readonly MiotsuBuildStatus[]
}>

export type MiotsuPushStatusResult =
  | { ok: true; status: MiotsuPushStatus }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuPushResetListPage = Readonly<{
  objectives: readonly Readonly<{
    objectiveId: string
    revision: number
    status: MiotsuObjectiveStatus
    graphVersion: string
    repository: MiotsuObjectiveRepository | null
    target: string | null
    deliveryId?: string
    deliveryName?: string
  }>[]
  nextCursor: string | null
}>

export type MiotsuPushResetListResult =
  | { ok: true; page: MiotsuPushResetListPage }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuPushResetReadResult =
  | { ok: true; objective: MiotsuPushResetListPage['objectives'][number] }
  | { ok: false; error: MiotsuCredentialError }
