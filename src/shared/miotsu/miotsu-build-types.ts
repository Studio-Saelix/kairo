import type { MiotsuObjectiveStatus } from './miotsu-objective-types'

/** The local gate around receiving builds. Connecting a token with objectives:claim is the consent. */
export const MIOTSU_BUILD_DEFAULT_ENABLED = true

/** A per-profile allowlist entry for an explicit repositoryRef to local project mapping. */
export type MiotsuBuildRepositoryMapping = Readonly<{
  /** The objective's repositoryRef, for example owner/name. */
  repositoryRef: string
  /** The local Kairo project that accepts it. */
  repoId: string
}>

/** A local project and the origin Kairo checks for Miotsu builds. */
export type MiotsuBuildProject = Readonly<{
  repoId: string
  displayName: string
  /** host/owner/name, or null when origin is not a forge URL. */
  origin: string | null
}>

/** The profile settings K4 reads and the settings writer can update. */
export type MiotsuBuildSettingsSlice = {
  miotsuReceiveBuilds: boolean
  miotsuBuildRepoIds: string[]
  miotsuBuildRepositoryMappings: MiotsuBuildRepositoryMapping[]
}

/** What the task page shows for one objective the build engine owns. */
export type MiotsuBuildPhase = 'waiting' | 'starting' | 'running' | 'stopping' | 'blocked'

export type MiotsuBuildStatus = Readonly<{
  objectiveId: string
  revision: number
  phase: MiotsuBuildPhase
  /** A user-facing reason with the remedy; only for blocked. */
  reason: string | null
  branch: string | null
  workspaceId: string | null
  updatedAt: string
}>

/** The objective states the build engine never acts on. */
export function isTerminalMiotsuObjectiveStatus(status: MiotsuObjectiveStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

export function isBotMiotsuTarget(target: string | null | undefined): boolean {
  return typeof target === 'string' && target.startsWith('bot:')
}
