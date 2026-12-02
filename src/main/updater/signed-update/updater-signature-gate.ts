import { app } from 'electron'
import path from 'node:path'
import { isKairoReleaseDownloadUrl } from '../../../shared/releases/kairo-release-feed-guard'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { UpdaterCheckState } from '../lifecycle/updater-check-state'
import { clearTrackedLinuxPackageArtifact } from '../linux-package/linux-package-update-recovery'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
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
  private downloadedUpdateEventSequence = 0
  private currentDownloadedUpdateEvent = 0

  /** Each update-downloaded event gets a fence; production AppImages reuse one pending path. */
  protected beginDownloadedUpdateEvent(): number {
    this.currentDownloadedUpdateEvent = ++this.downloadedUpdateEventSequence
    return this.currentDownloadedUpdateEvent
  }

  protected isCurrentDownloadedUpdateEvent(fence: number): boolean {
    return this.currentDownloadedUpdateEvent === fence
  }

  /** Record the base so the gate fetches `.sig` beside the artifact it just downloaded. */
  protected applyUpdateFeed(url: string): void {
    if (!isKairoReleaseDownloadUrl(url)) {
      throw new Error(`Refusing a non-Kairo update feed: ${url}`)
    }
    this.activeUpdateFeedUrl = url
    this.getAutoUpdater().setFeedURL(getGenericUpdateFeedOptions(url))
  }

  /** A new check or download invalidates the previous artifact's verdict before any install. */
  protected clearDownloadedUpdateArtifact(): void {
    this.downloadedArtifactPath = null
    this.verifiedUpdateArtifact = null
    this.currentDownloadedUpdateEvent = 0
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
    if (!this.autoUpdater) {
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
      beginDownloadedUpdateEvent: () => this.beginDownloadedUpdateEvent(),
      isCurrentDownloadedUpdateEvent: (fence) => this.isCurrentDownloadedUpdateEvent(fence),
      armQuitInstallHandler: () => this.armQuitInstallHandler(),
      allowQuitInstallAfterVerification: () => this.implicitInstallOnQuit
    }
  }

  protected async verifyDownloadedUpdateSignature(
    version: string,
    downloadedFile?: string | null,
    fence: number = this.currentDownloadedUpdateEvent,
    sourcePath?: string
  ): Promise<UpdateSignatureVerdict | null> {
    if (downloadedFile) {
      this.downloadedArtifactPath = downloadedFile
    }
    // Re-verification always replaces the cached verdict, including when the file was swapped.
    this.verifiedUpdateArtifact = null
    const artifactPath = sourcePath ?? this.downloadedArtifactPath
    if (this.activeUpdateSource === 'local') {
      return this.isCurrentDownloadedUpdateEvent(fence) ? { ok: true, kid: 'local-build' } : null
    }
    if (!artifactPath || !this.downloadedArtifactPath) {
      return this.isCurrentDownloadedUpdateEvent(fence)
        ? {
            ok: false,
            reason: 'artifact-unreadable',
            coded: updaterCodedMessage('updateSignatureUnreadable')
          }
        : null
    }
    const verdict = await verifyKairoUpdateSignature({
      artifactPath,
      artifactFilename: path.basename(this.downloadedArtifactPath),
      feedUrl: this.activeUpdateFeedUrl,
      targetVersion: version,
      runningVersion: app.getVersion(),
      platform: resolveUpdatePlatform(),
      allowDowngrade: this.isPinnedBuildActive,
      fetchSignature: fetchUpdateSignature
    })
    if (!this.isCurrentDownloadedUpdateEvent(fence)) {
      return null
    }
    if (verdict.ok) {
      this.verifiedUpdateArtifact = {
        version,
        path: this.downloadedArtifactPath,
        kid: verdict.kid
      }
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
