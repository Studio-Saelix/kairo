import { describe, expect, it, vi } from 'vitest'
import type { UpdaterHandlerContext } from './updater-handler-context'
import { handleUpdateDownloaded } from './updater-downloaded-event'

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' }
}))

function createContext(options: {
  downloadedFile: string
  verify: () => Promise<{ ok: true; kid: string }>
}) {
  let artifact: string | null = options.downloadedFile
  const sendStatus = vi.fn()
  const clearDownloadedUpdateArtifact = vi.fn(() => {
    artifact = null
  })
  const context = {
    rememberDownloadedUpdateArtifact: (file: string | null | undefined) => {
      artifact = file ?? null
    },
    getDownloadedUpdateArtifact: () => artifact,
    getCurrentStatus: () => ({ state: 'downloading', version: '2.0.0' }),
    getPendingInstallVersion: () => '2.0.0',
    shouldAcceptDownloadedUpdate: () => true,
    clearDownloadedUpdateArtifact,
    clearBackgroundCheckLaunchPending: vi.fn(),
    isLocalBuildCheck: () => false,
    isPinnedBuildCheck: () => false,
    clearAvailableUpdateContext: vi.fn(),
    sendStatus,
    armQuitInstallHandler: vi.fn(),
    verifyDownloadedUpdateSignature: options.verify,
    autoUpdater: { autoInstallOnAppQuit: false },
    allowQuitInstallAfterVerification: () => true,
    recordUpdaterLifecycle: vi.fn(),
    isMacStagingDeferredToInstall: () => false,
    watchMacStaging: vi.fn(),
    getKnownReleaseUrl: () => null
  }
  return {
    // SAFETY: handleUpdateDownloaded only calls the members this test double supplies.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test double for handler context.
    context: context as unknown as UpdaterHandlerContext,
    sendStatus,
    clearDownloadedUpdateArtifact,
    replaceArtifact: (file: string) => {
      artifact = file
    }
  }
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('handleUpdateDownloaded', () => {
  it('drops the event when a newer artifact was remembered while verification awaited', async () => {
    let resolveVerify: (value: { ok: true; kid: string }) => void = () => {}
    const verify = vi.fn(
      () =>
        new Promise<{ ok: true; kid: string }>((resolve) => {
          resolveVerify = resolve
        })
    )
    const harness = createContext({ downloadedFile: '/fixture/old.AppImage', verify })

    handleUpdateDownloaded(harness.context, {
      version: '2.0.0',
      downloadedFile: '/fixture/old.AppImage'
    })
    harness.replaceArtifact('/fixture/new.AppImage')
    resolveVerify({ ok: true, kid: 'release' })
    await flushAsync()

    expect(verify).toHaveBeenCalledWith('2.0.0', '/fixture/old.AppImage')
    expect(harness.sendStatus).not.toHaveBeenCalled()
    expect(harness.clearDownloadedUpdateArtifact).not.toHaveBeenCalled()
    expect(harness.context.getDownloadedUpdateArtifact()).toBe('/fixture/new.AppImage')
  })

  it('publishes the downloaded state when its artifact is still current', async () => {
    const harness = createContext({
      downloadedFile: '/fixture/current.AppImage',
      verify: async () => ({ ok: true, kid: 'release' })
    })

    handleUpdateDownloaded(harness.context, {
      version: '2.0.0',
      downloadedFile: '/fixture/current.AppImage'
    })
    await flushAsync()

    expect(harness.sendStatus).toHaveBeenCalledWith({
      state: 'downloaded',
      version: '2.0.0',
      releaseUrl: null
    })
  })
})
