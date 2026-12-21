import { app } from 'electron'
import path from 'node:path'
import { isKairoReleaseDownloadUrl } from '../../../shared/releases/kairo-release-feed-guard'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { UpdaterCheckState } from '../lifecycle/updater-check-state'
import { clearTrackedLinuxPackageArtifact } from '../linux-package/linux-package-update-recovery'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import {
  getGenericUpdateFeedOptions,
  type GenericUpdateFeedConfigOptions
} from '../updater-generic-feed-options'
import { fetchUpdateSignature } from './update-signature-fetch'
import {
  resolveUpdatePlatform,
  verifyKairoUpdateSignature,
  type UpdateSignatureVerdict
} from './update-signature'
import { isVerifiedUpdateArtifactForInstall } from './verified-update-artifact'

/**
 * Every Kairo release feed (stable, RC and dev channels) must sign its artifacts. Local build
 * switching serves a developer's own tree and stays outside the release trust boundary.
 */
export abstract class UpdaterSignatureGate extends UpdaterCheckState {
  /** Record the base so the gate fetches `.sig` beside the artifact it just downloaded. */
  protected applyUpdateFeed(url: string, options?: GenericUpdateFeedConfigOptions): void {
    if (!isKairoReleaseDownloadUrl(url)) {
      throw new Error(`Refusing a non-Kairo update feed: ${url}`)
    }
    this.activeUpdateFeedUrl = url
    this.getAutoUpdater().setFeedURL(getGenericUpdateFeedOptions(url, options))
  }

  /** A new check or download invalidates the previous artifact's verdict before any install. */
  protected clearDownloadedUpdateArtifact(): void {
    this.downloadedArtifactPath = null
    this.verifiedUpdateArtifact = null
    clearTrackedLinuxPackageArtifact()
    if (this.autoUpdater) {
      this.autoUpdater.autoInstallOnAppQuit = false
    }
  }

  /**
   * electron-updater registers its quit handler synchronously after update-downloaded. Expose the
   * flag only for that registration, then fail closed until the async gate passes.
   */
  protected armQuitInstallHandler(): void {
    // Arming a team-deferred mac download would make MacUpdater replace what macOS already prepared.
    if (!this.autoUpdater || this.macTeamDownloadDeferred) {
      return
    }
    this.autoUpdater.autoInstallOnAppQuit = true
    queueMicrotask(() => {
      if (this.autoUpdater) {
        this.autoUpdater.autoInstallOnAppQuit = false
      }
    })
  }

  /** Remember the artifact electron-updater just produced, dropping any verdict for the old one. */
  protected rememberDownloadedUpdateArtifact(downloadedFile: string | null | undefined): void {
    this.downloadedArtifactPath = downloadedFile ?? null
    this.verifiedUpdateArtifact = null
    if (this.autoUpdater) {
      this.autoUpdater.autoInstallOnAppQuit = false
    }
  }

  /** Only a verified artifact matching the pending version may install on a normal quit. */
  protected hasVerifiedPendingArtifact(version: string): boolean {
    return isVerifiedUpdateArtifactForInstall(
      this.verifiedUpdateArtifact,
      version,
      this.downloadedArtifactPath
    )
  }

  /** Event-handler callbacks that keep the pending artifact and its verdict in one place. */
  protected updateSignatureHandlerContext() {
    return {
      clearDownloadedUpdateArtifact: () => this.clearDownloadedUpdateArtifact(),
      rememberDownloadedUpdateArtifact: (downloadedFile) =>
        this.rememberDownloadedUpdateArtifact(downloadedFile),
      armQuitInstallHandler: () => this.armQuitInstallHandler(),
      allowQuitInstallAfterVerification: () => this.implicitInstallOnQuit
    }
  }

  protected async verifyDownloadedUpdateSignature(
    version: string,
    downloadedFile?: string | null
  ): Promise<UpdateSignatureVerdict> {
    if (downloadedFile) {
      this.downloadedArtifactPath = downloadedFile
    }
    // Re-verification always replaces the cached verdict, including when the file was swapped.
    this.verifiedUpdateArtifact = null
    const artifactPath = this.downloadedArtifactPath
    if (this.activeUpdateSource === 'local') {
      return { ok: true, kid: 'local-build' }
    }
    if (!artifactPath) {
      return {
        ok: false,
        reason: 'artifact-unreadable',
        coded: updaterCodedMessage('updateSignatureUnreadable')
      }
    }
    const verdict = await verifyKairoUpdateSignature({
      artifactPath,
      artifactFilename: path.basename(artifactPath),
      feedUrl: this.activeUpdateFeedUrl,
      targetVersion: version,
      runningVersion: app.getVersion(),
      platform: resolveUpdatePlatform(),
      allowDowngrade: this.isPinnedBuildActive,
      fetchSignature: fetchUpdateSignature
    })
    if (verdict.ok) {
      this.verifiedUpdateArtifact = { version, path: artifactPath, kid: verdict.kid }
    }
    return verdict
  }

  protected rejectUnverifiedInstall(version: string, verdict: UpdateSignatureVerdict): void {
    if (verdict.ok) {
      return
    }
    this.clearDownloadedUpdateArtifact()
    recordUpdaterLifecycle(
      'update_signature_rejected',
      { version: version || null, reason: verdict.reason },
      { level: 'warn', message: 'Refused an update that failed signature verification' }
    )
    this.sendToMainWindow('updater:quitAndInstallAborted')
    this.sendStatus(
      {
        state: 'error',
        version,
        failurePhase: 'install',
        retryable: isRetryableSignatureFailure(verdict),
        ...verdict.coded
      },
      { force: true }
    )
  }
}

/** Fail the download with a clear message; never leave a rejected artifact installable. */
export function rejectUnverifiedDownloadStatus(
  sendStatus: (status: UpdateStatus) => void,
  version: string,
  verdict: UpdateSignatureVerdict
): void {
  if (verdict.ok) {
    return
  }
  sendStatus({
    state: 'error',
    version,
    failurePhase: 'download',
    retryable: isRetryableSignatureFailure(verdict),
    ...verdict.coded
  })
}

function isRetryableSignatureFailure(verdict: UpdateSignatureVerdict): boolean {
  return (
    !verdict.ok &&
    (verdict.reason === 'missing-signature' || verdict.reason === 'artifact-unreadable')
  )
}
