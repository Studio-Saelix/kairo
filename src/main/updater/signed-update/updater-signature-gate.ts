import { app } from 'electron'
import path from 'node:path'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import type { QuitTimeInstall } from '../install/quit-time-install'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import { clearTrackedLinuxPackageArtifact } from '../linux-package/linux-package-update-recovery'
import type { UpdateFeed } from '../releases/update-feed'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { fetchUpdateSignature } from './update-signature-fetch'
import {
  resolveUpdatePlatform,
  verifyKairoUpdateSignature,
  type UpdateSignatureVerdict
} from './update-signature'
import {
  isVerifiedUpdateArtifactForInstall,
  type VerifiedUpdateArtifact
} from './verified-update-artifact'

/**
 * Every Kairo release feed (stable, RC and dev channels) must sign its artifacts. Local build
 * switching serves a developer's own tree and stays outside the release trust boundary.
 */
export class UpdateSignatureGate {
  // Native updater's pending artifact, captured at update-downloaded for the install-time gate.
  private downloadedArtifactPath: string | null = null
  // Set only by a successful gate run for downloadedArtifactPath; in-memory, so a restart clears it.
  private verifiedUpdateArtifact: VerifiedUpdateArtifact | null = null

  constructor(
    private readonly deps: {
      feed: UpdateFeed
      status: UpdateStatusPublisher
      quitTimeInstall: QuitTimeInstall
    }
  ) {}

  /** A new check or download invalidates the previous artifact's verdict before any install. */
  clearDownloadedUpdateArtifact(): void {
    this.downloadedArtifactPath = null
    this.verifiedUpdateArtifact = null
    clearTrackedLinuxPackageArtifact()
    const autoUpdater = this.deps.feed.loadedUpdater
    if (autoUpdater) {
      autoUpdater.autoInstallOnAppQuit = false
    }
  }

  /**
   * electron-updater registers its quit handler synchronously after update-downloaded. Expose the
   * flag only for that registration, then fail closed until the async gate passes.
   */
  armQuitInstallHandler(): void {
    // Arming a team-deferred mac download would make MacUpdater replace what macOS already prepared.
    const autoUpdater = this.deps.feed.loadedUpdater
    if (!autoUpdater || this.deps.quitTimeInstall.isMacDownloadDeferred()) {
      return
    }
    autoUpdater.autoInstallOnAppQuit = true
    queueMicrotask(() => {
      if (this.deps.feed.loadedUpdater === autoUpdater) {
        autoUpdater.autoInstallOnAppQuit = false
      }
    })
  }

  /** Remember the artifact electron-updater just produced, dropping any verdict for the old one. */
  rememberDownloadedUpdateArtifact(downloadedFile: string | null | undefined): void {
    this.downloadedArtifactPath = downloadedFile ?? null
    this.verifiedUpdateArtifact = null
    const autoUpdater = this.deps.feed.loadedUpdater
    if (autoUpdater) {
      autoUpdater.autoInstallOnAppQuit = false
    }
  }

  /** Only a verified artifact matching the pending version may install on a normal quit. */
  hasVerifiedPendingArtifact(version: string): boolean {
    return isVerifiedUpdateArtifactForInstall(
      this.verifiedUpdateArtifact,
      version,
      this.downloadedArtifactPath
    )
  }

  /** Whether an installation on normal quit may be armed for this session. */
  allowQuitInstallAfterVerification(): boolean {
    return this.deps.quitTimeInstall.isSupported
  }

  async verifyDownloadedUpdateSignature(
    version: string,
    downloadedFile?: string | null
  ): Promise<UpdateSignatureVerdict> {
    if (downloadedFile) {
      this.downloadedArtifactPath = downloadedFile
    }
    // Re-verification always replaces the cached verdict, including when the file was swapped.
    this.verifiedUpdateArtifact = null
    const artifactPath = this.downloadedArtifactPath
    if (this.deps.feed.source === 'local') {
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
      feedUrl: this.deps.feed.activeReleaseFeedUrl,
      targetVersion: version,
      runningVersion: app.getVersion(),
      platform: resolveUpdatePlatform(),
      allowDowngrade: this.deps.feed.isPinnedBuild,
      fetchSignature: fetchUpdateSignature
    })
    if (verdict.ok) {
      this.verifiedUpdateArtifact = { version, path: artifactPath, kid: verdict.kid }
    }
    return verdict
  }

  rejectUnverifiedInstall(version: string, verdict: UpdateSignatureVerdict): void {
    if (verdict.ok) {
      return
    }
    this.clearDownloadedUpdateArtifact()
    recordUpdaterLifecycle(
      'update_signature_rejected',
      { version: version || null, reason: verdict.reason },
      { level: 'warn', message: 'Refused an update that failed signature verification' }
    )
    this.deps.status.notifyWindow('updater:quitAndInstallAborted')
    this.deps.status.send(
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
