import { describe, expect, it, vi } from 'vitest'
import type * as DownloadedStatusModule from './linux-package/linux-package-downloaded-status'
import type { UpdaterHandlerContext } from './updater-handler-context'
import { handleUpdateDownloaded } from './updater-downloaded-event'
import { preExtractDownloadedAppImageUpdate } from '../cli/appimage/appimage-copy-pre-extraction'

const statusProbe = vi.hoisted(() => ({
  resolve: async (..._args: unknown[]): Promise<unknown> => null
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' }
}))

vi.mock('../cli/appimage/appimage-copy-pre-extraction', () => ({
  predictInstalledAppImagePath: (appImagePath: string) => appImagePath,
  preExtractDownloadedAppImageUpdate: vi.fn(async () => true)
}))

vi.mock('./linux-package/appimage-runtime-identity-async', () => ({
  resolveAppImageRuntimeIdentityAsync: async () => ({
    appImagePath: '/fixture/installed/Kairo-1.0.0.AppImage'
  })
}))

vi.mock('./signed-update/updater-downloaded-snapshot', () => ({
  snapshotDownloadedUpdate: vi.fn(async (path: string) => ({
    path: `${path}.verified`,
    dispose: vi.fn(async () => {})
  }))
}))

vi.mock('./linux-package/linux-package-downloaded-status', async (importOriginal) => ({
  ...(await importOriginal<typeof DownloadedStatusModule>()),
  resolveLinuxPackageDownloadedStatus: (...args: unknown[]) => statusProbe.resolve(...args)
}))

type HarnessOptions = {
  downloadedFile: string
  verify: (version: string, file: string, fence: number) => Promise<unknown>
}

function createContext(options: HarnessOptions) {
  let artifact: string | null = options.downloadedFile
  let sequence = 0
  let currentFence = 0
  const sendStatus = vi.fn()
  const clearDownloadedUpdateArtifact = vi.fn(() => {
    artifact = null
    currentFence = 0
  })
  const context = {
    beginDownloadedUpdateEvent: () => {
      currentFence = ++sequence
      return currentFence
    },
    isCurrentDownloadedUpdateEvent: (fence: number) => fence === currentFence,
    rememberDownloadedUpdateArtifact: (file: string | null | undefined) => {
      artifact = file ?? null
    },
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
    startNewerEvent: (file = options.downloadedFile) => {
      currentFence = ++sequence
      artifact = file
    },
    getArtifact: () => artifact
  }
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('handleUpdateDownloaded', () => {
  it('drops a stale event even when the newer download reuses the same path', async () => {
    let resolveVerify: (value: { ok: true; kid: string }) => void = () => {}
    const verify = vi.fn(
      (_version: string, _file: string, _fence: number) =>
        new Promise<{ ok: true; kid: string }>((resolve) => {
          resolveVerify = resolve
        })
    )
    const harness = createContext({ downloadedFile: '/fixture/pending.AppImage', verify })

    handleUpdateDownloaded(harness.context, {
      version: '2.0.0',
      downloadedFile: '/fixture/pending.AppImage'
    })
    await vi.waitFor(() => expect(verify).toHaveBeenCalled(), { timeout: 1000 })
    harness.startNewerEvent()
    resolveVerify({ ok: true, kid: 'release' })
    await flushAsync()

    expect(verify).toHaveBeenCalledWith(
      '2.0.0',
      '/fixture/pending.AppImage',
      1,
      '/fixture/pending.AppImage.verified'
    )
    expect(harness.sendStatus).not.toHaveBeenCalled()
    expect(harness.clearDownloadedUpdateArtifact).not.toHaveBeenCalled()
    expect(preExtractDownloadedAppImageUpdate).not.toHaveBeenCalled()
    expect(harness.getArtifact()).toBe('/fixture/pending.AppImage')
  })

  it('does not publish a status or extract after a newer event during status resolution', async () => {
    const harness = createContext({
      downloadedFile: '/fixture/pending.AppImage',
      verify: async () => ({ ok: true, kid: 'release' })
    })
    statusProbe.resolve = async () => {
      harness.startNewerEvent()
      return {
        state: 'error',
        messageCode: 'linuxPackageMetadataUnusable',
        version: '2.0.0',
        retryable: false
      }
    }

    handleUpdateDownloaded(harness.context, {
      version: '2.0.0',
      downloadedFile: '/fixture/pending.AppImage'
    })
    await flushAsync()

    expect(harness.sendStatus).not.toHaveBeenCalled()
    expect(preExtractDownloadedAppImageUpdate).not.toHaveBeenCalled()
  })

  it('publishes and extracts when the event is still current', async () => {
    statusProbe.resolve = async () => null
    const harness = createContext({
      downloadedFile: '/fixture/current.AppImage',
      verify: async () => ({ ok: true, kid: 'release' })
    })

    handleUpdateDownloaded(harness.context, {
      version: '2.0.0',
      downloadedFile: '/fixture/current.AppImage'
    })
    await flushAsync()

    expect(preExtractDownloadedAppImageUpdate).toHaveBeenCalledWith(
      '/fixture/current.AppImage.verified',
      expect.any(Function),
      expect.objectContaining({ downloadVerified: true })
    )
    expect(harness.sendStatus).toHaveBeenCalledWith({
      state: 'downloaded',
      version: '2.0.0',
      releaseUrl: null
    })
  })
})
