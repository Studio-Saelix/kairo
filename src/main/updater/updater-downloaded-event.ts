import { app } from 'electron'
import {
  predictInstalledAppImagePath,
  preExtractDownloadedAppImageUpdate
} from '../cli/appimage/appimage-copy-pre-extraction'
import { resolveAppImageRuntimeIdentityAsync } from './linux-package/appimage-runtime-identity-async'
import { snapshotDownloadedUpdate } from './signed-update/updater-downloaded-snapshot'
import {
  resolveLinuxPackageDownloadedStatus,
  shouldIgnoreDownloadedUpdateEvent
} from './linux-package/linux-package-downloaded-status'
import * as linuxPackageRecovery from './linux-package/linux-package-update-recovery'
import { isMacInstallerReady } from './mac-install/updater-mac-install'
import { compareVersions } from './releases/updater-fallback'
import { rejectUnverifiedDownloadStatus } from './signed-update/updater-signature-gate'
import type { UpdaterHandlerContext } from './updater-handler-context'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'

export type DownloadedUpdateInfo = { version: string; downloadedFile: string }

/**
 * One completed download. Verification is the choke point: a replaced artifact drops the old
 * verdict before any early return, and only a passing gate may re-enable install-on-quit.
 */
export function handleUpdateDownloaded(
  context: UpdaterHandlerContext,
  info: DownloadedUpdateInfo
): void {
  // An older download can finish after a new target replaces it.
  const obsolete = shouldIgnoreDownloadedUpdateEvent(
    context.getCurrentStatus(),
    info.version,
    context.getPendingInstallVersion()
  )
  if (!context.shouldAcceptDownloadedUpdate(info.version, obsolete)) {
    // A rejected event must not clear a newer event's artifact or recovery state.
    return
  }
  const fence = context.beginDownloadedUpdateEvent()
  context.rememberDownloadedUpdateArtifact(info.downloadedFile)
  context.clearBackgroundCheckLaunchPending()
  if (
    !context.isLocalBuildCheck() &&
    !context.isPinnedBuildCheck() &&
    compareVersions(info.version, app.getVersion()) <= 0
  ) {
    context.clearAvailableUpdateContext()
    context.clearDownloadedUpdateArtifact()
    context.sendStatus({ state: 'not-available' })
    return
  }

  context.armQuitInstallHandler()

  void (async () => {
    const appImagePath =
      process.platform === 'linux'
        ? (await resolveAppImageRuntimeIdentityAsync())?.appImagePath
        : undefined
    const snapshot = appImagePath
      ? await snapshotDownloadedUpdate(info.downloadedFile).catch(() => null)
      : null
    if (!context.isCurrentDownloadedUpdateEvent(fence)) {
      await snapshot?.dispose()
      return
    }
    const signature = await context.verifyDownloadedUpdateSignature(
      info.version,
      info.downloadedFile,
      fence,
      snapshot?.path
    )
    // A newer update-downloaded event supersedes this fence while verification awaits.
    if (!signature || !context.isCurrentDownloadedUpdateEvent(fence)) {
      await snapshot?.dispose()
      return
    }
    if (!signature.ok) {
      await snapshot?.dispose()
      context.clearDownloadedUpdateArtifact()
      rejectUnverifiedDownloadStatus(context.sendStatus, info.version, signature)
      return
    }
    // applyTeamPolicyBeforeQuit re-checks the verdict when the app actually quits.
    context.autoUpdater.autoInstallOnAppQuit = context.allowQuitInstallAfterVerification()
    const macInstallerReady = process.platform === 'darwin' ? isMacInstallerReady() : true
    recordUpdaterLifecycle('update_downloaded', { version: info.version, macInstallerReady })
    const linuxPackageStatus = await resolveLinuxPackageDownloadedStatus(info, () =>
      context.isCurrentDownloadedUpdateEvent(fence)
    )
    if (!context.isCurrentDownloadedUpdateEvent(fence)) {
      await snapshot?.dispose()
      return
    }
    // Launch the updated daemon from the verified private snapshot, never the mutable pending path.
    if (snapshot && appImagePath) {
      const installedAppImagePath = predictInstalledAppImagePath(appImagePath, info.downloadedFile)
      void preExtractDownloadedAppImageUpdate(
        snapshot.path,
        (filePath) => linuxPackageRecovery.isInUpdaterPendingCache(filePath),
        { appImagePath, installedAppImagePath, downloadVerified: true }
      ).finally(() => snapshot.dispose())
    }
    if (linuxPackageStatus) {
      context.sendStatus(linuxPackageStatus)
      return
    }
    // Squirrel must finish staging before macOS can install.
    if (
      process.platform === 'darwin' &&
      !macInstallerReady &&
      !context.isMacStagingDeferredToInstall()
    ) {
      recordUpdaterLifecycle('macos_waiting_for_squirrel', { version: info.version })
      context.watchMacStaging(info.version)
      context.sendStatus({ state: 'downloading', percent: 100, version: info.version })
      return
    }
    context.sendStatus({
      state: 'downloaded',
      version: info.version,
      releaseUrl: context.getKnownReleaseUrl()
    })
  })()
}
