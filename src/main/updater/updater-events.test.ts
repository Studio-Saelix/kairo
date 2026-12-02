import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { UpdaterHandlerContext } from './updater-handler-context'

const detectExternallyManagedLinuxInstall = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { getVersion: () => '1.0.0' })
}))

vi.mock('./mac-install/updater-mac-install', () => ({
  registerMacUpdaterEvents: vi.fn(),
  resetMacInstallState: vi.fn()
}))

vi.mock('./releases/updater-changelog', () => ({
  fetchChangelog: async () => 'Example changelog'
}))

vi.mock('./releases/updater-daemon-protocol-hold', () => ({
  updateInfoDaemonProtocolError: () => null
}))

vi.mock('./releases/updater-system-requirement', () => ({
  getUnsupportedSystemUpdate: () => null
}))

vi.mock('./releases/updater-fallback', () => ({
  compareVersions: () => 1
}))

vi.mock('./linux-package/linux-update-package-type', () => ({
  detectExternallyManagedLinuxInstall
}))

vi.mock('./updater-downloaded-event', () => ({
  handleUpdateDownloaded: vi.fn()
}))

import { registerAutoUpdaterHandlers } from './updater-events'

const UPDATE_INFO = {
  version: '2.0.0',
  files: [],
  path: '',
  sha512: '',
  releaseDate: ''
}

function createContext() {
  const autoUpdater = new EventEmitter()
  const publishUpdateOffer = vi.fn()
  const state: { activeAttempt: string | null } = { activeAttempt: 'attempt-1' }
  const context = {
    autoUpdater,
    publishUpdateOffer,
    clearBackgroundCheckLaunchPending: vi.fn(),
    clearAvailableUpdateContext: vi.fn(),
    consumeMissingManifestPrereleaseFallbackResult: () => null,
    getPublishingWindowLastGoodCheck: () => null,
    getMissingManifestPrereleaseFallbackUserInitiated: () => null,
    getCurrentStatus: () => ({ state: 'checking' }),
    getActiveUpdateCheckEventAttemptId: () => state.activeAttempt,
    getKnownReleaseUrl: () => null,
    getPendingInstallVersion: () => '2.0.0',
    getUserInitiatedCheck: () => false,
    handleQuitAndInstallFailure: () => false,
    isQuitAndInstallHandoffActive: () => false,
    hasInstallableDownloadedVersion: () => false,
    isLocalBuildCheck: () => false,
    isPinnedBuildCheck: () => false,
    shouldHandleUpdaterErrorEvent: () => false,
    clearUpdateAvailableEventPending: vi.fn(),
    isActiveUpdateCheckAttempt: (id: string) => id === state.activeAttempt,
    markUpdateCheckEventAttempt: () => true,
    markUpdateAvailableEventPending: vi.fn(),
    markMissingManifestPrereleaseFallbackChecking: vi.fn(),
    performQuitAndInstall: vi.fn(),
    commitStagedMacInstall: vi.fn(),
    finishMacStaging: vi.fn(),
    failMacStaging: vi.fn(),
    isAwaitingMacStaging: () => false,
    shouldDeferMacQuitForInstall: () => false,
    recordCompletedUpdateCheck: vi.fn(),
    restoreReleaseUpdateSource: vi.fn(),
    sendCheckFailureStatus: vi.fn(),
    sendErrorStatus: vi.fn(),
    sendStatus: vi.fn(),
    scheduleAutomaticUpdateCheck: vi.fn(),
    shouldSuppressMissingManifestPrereleaseFallbackEvent: () => false,
    suppressMissingManifestPrereleaseFallbackPromiseFailure: vi.fn(),
    setAvailableReleaseUrl: vi.fn(),
    setAvailableVersion: vi.fn(),
    setUserInitiatedCheck: vi.fn()
  }
  // SAFETY: the handlers only call the members this test double supplies.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test double for handler context.
  return { context: context as unknown as UpdaterHandlerContext, state, publishUpdateOffer }
}

describe('update-available handling', () => {
  it('drops an offer when a newer check starts while the external-install probe awaits', async () => {
    const harness = createContext()
    detectExternallyManagedLinuxInstall.mockImplementation(async () => {
      harness.state.activeAttempt = 'attempt-2'
      return false
    })
    registerAutoUpdaterHandlers(harness.context)

    harness.context.autoUpdater.emit('update-available', UPDATE_INFO)
    await vi.waitFor(() => expect(detectExternallyManagedLinuxInstall).toHaveBeenCalled(), {
      timeout: 1000
    })
    expect(harness.publishUpdateOffer).not.toHaveBeenCalled()
  })

  it('publishes the offer while its attempt is still active', async () => {
    detectExternallyManagedLinuxInstall.mockImplementation(async () => false)
    const harness = createContext()
    registerAutoUpdaterHandlers(harness.context)

    harness.context.autoUpdater.emit('update-available', UPDATE_INFO)
    await vi.waitFor(() => expect(harness.publishUpdateOffer).toHaveBeenCalled(), { timeout: 1000 })

    expect(harness.publishUpdateOffer).toHaveBeenCalledWith(
      { state: 'available', version: '2.0.0', changelog: 'Example changelog' },
      { eligible: true, backgroundCheck: true }
    )
  })
})
