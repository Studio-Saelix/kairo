import type { UpdateStatus } from '../../shared/updater/update-status-types'
import type { ElectronAutoUpdater } from './electron-updater-loader'
import type { UpdateSignatureVerdict } from './signed-update/update-signature'

export type UpdaterHandlerContext = {
  autoUpdater: ElectronAutoUpdater
  clearBackgroundCheckLaunchPending: () => void
  clearAvailableUpdateContext: () => void
  consumeMissingManifestPrereleaseFallbackResult: () => { userInitiated: boolean } | null
  getPublishingWindowLastGoodCheck: () => { lastGoodTag: string } | null
  getMissingManifestPrereleaseFallbackUserInitiated: () => boolean | null
  getCurrentStatus: () => UpdateStatus
  getActiveUpdateCheckEventAttemptId: () => number | null
  getKnownReleaseUrl: () => string | undefined
  getPendingInstallVersion: () => string
  getUserInitiatedCheck: () => boolean
  handleQuitAndInstallFailure: (error?: unknown) => boolean
  isQuitAndInstallHandoffActive: () => boolean
  hasInstallableDownloadedVersion: () => boolean
  isLocalBuildCheck: () => boolean
  isPinnedBuildCheck: () => boolean
  shouldHandleUpdaterErrorEvent: () => boolean
  clearUpdateAvailableEventPending: (attemptId: number | null) => void
  isActiveUpdateCheckAttempt: (attemptId: number) => boolean
  markUpdateCheckEventAttempt: () => boolean
  markUpdateAvailableEventPending: (attemptId: number | null) => void
  markMissingManifestPrereleaseFallbackChecking: () => void
  performQuitAndInstall: () => void | Promise<void>
  commitStagedMacInstall: () => void
  finishMacStaging: () => string | null
  failMacStaging: (error: unknown) => void
  isAwaitingMacStaging: () => boolean
  isMacStagingDeferredToInstall: () => boolean
  shouldAcceptDownloadedUpdate: (version: string, obsolete: boolean) => boolean
  clearDownloadedUpdateArtifact: () => void
  rememberDownloadedUpdateArtifact: (downloadedFile: string | null | undefined) => void
  beginDownloadedUpdateEvent: () => number
  isCurrentDownloadedUpdateEvent: (fence: number) => boolean
  armQuitInstallHandler: () => void
  allowQuitInstallAfterVerification: () => boolean
  watchMacStaging: (version: string) => void
  shouldDeferMacQuitForInstall: () => boolean
  recordCompletedUpdateCheck: () => void
  verifyDownloadedUpdateSignature: (
    version: string,
    downloadedFile?: string | null,
    fence?: number,
    sourcePath?: string
  ) => Promise<UpdateSignatureVerdict | null>
  restoreReleaseUpdateSource: () => void
  sendCheckFailureStatus: (
    message: string,
    userInitiated?: boolean,
    source?: 'event' | 'promise' | 'fallback-promise',
    sourceError?: unknown
  ) => Promise<void>
  sendErrorStatus: (message: string, userInitiated?: boolean) => void
  sendStatus: (status: UpdateStatus) => void
  publishUpdateOffer: (
    status: UpdateStatus,
    options: { eligible: boolean; backgroundCheck: boolean }
  ) => void
  scheduleAutomaticUpdateCheck: (delayMs: number) => void
  shouldSuppressMissingManifestPrereleaseFallbackEvent: (message: string, error: unknown) => boolean
  suppressMissingManifestPrereleaseFallbackPromiseFailure: (message: string) => void
  setAvailableReleaseUrl: (releaseUrl: string | null) => void
  setAvailableVersion: (version: string | null) => void
  setUserInitiatedCheck: (value: boolean) => void
}
