import { app } from 'electron'
import path from 'node:path'
import { isKairoReleaseDownloadUrl } from '../../../shared/releases/kairo-release-feed-guard'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { UpdaterCheckState } from '../lifecycle/updater-check-state'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import { fetchUpdateSignature } from './update-signature-fetch'
import { verifyKairoUpdateSignature, type UpdateSignatureVerdict } from './update-signature'

/**
 * Every Kairo release feed (stable, RC and dev channels) must sign its artifacts. Local build
 * switching serves a developer's own tree and stays outside the release trust boundary.
 */
export abstract class UpdaterSignatureGate extends UpdaterCheckState {
  /** Record the base so the gate fetches `.sig` beside the artifact it just downloaded. */
  protected applyUpdateFeed(url: string): void {
    if (!isKairoReleaseDownloadUrl(url)) {
      throw new Error(`Refusing a non-Kairo update feed: ${url}`)
    }
    this.activeUpdateFeedUrl = url
    this.getAutoUpdater().setFeedURL(getGenericUpdateFeedOptions(url))
  }

  protected async verifyDownloadedUpdateSignature(
    version: string,
    downloadedFile?: string | null
  ): Promise<UpdateSignatureVerdict> {
    this.downloadedArtifactPath = downloadedFile ?? this.downloadedArtifactPath
    if (this.activeUpdateSource === 'local') {
      return { ok: true, kid: 'local-build' }
    }
    const artifactPath = this.downloadedArtifactPath
    if (!artifactPath) {
      return {
        ok: false,
        reason: 'artifact-unreadable',
        coded: updaterCodedMessage('updateSignatureUnreadable')
      }
    }
    return verifyKairoUpdateSignature({
      artifactPath,
      artifactFilename: path.basename(artifactPath),
      feedUrl: this.activeUpdateFeedUrl,
      targetVersion: version,
      runningVersion: app.getVersion(),
      allowDowngrade: this.isPinnedBuildActive,
      fetchSignature: fetchUpdateSignature
    })
  }

  protected rejectUnverifiedInstall(version: string, verdict: UpdateSignatureVerdict): void {
    if (verdict.ok) {
      return
    }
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
