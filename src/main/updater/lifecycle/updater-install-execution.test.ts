import { describe, expect, it, vi } from 'vitest'
import { UpdaterInstallExecution } from './updater-install-execution'

vi.mock('electron', () => ({ app: { getVersion: () => '1.0.0' } }))

describe('performQuitAndInstall', () => {
  it('releases the renderer when the pending download was replaced', async () => {
    const sendToMainWindow = vi.fn()
    const resetQuitForUpdateState = vi.fn()
    const host = {
      quitAndInstallInProgress: false,
      pendingQuitAndInstallTimer: null,
      getPendingInstallVersion: () => '2.0.0',
      deferHeadlessServeInstall: () => false,
      getLinuxPackageType: () => 'non-root',
      canProceedWithInstall: () => true,
      verifyDownloadedUpdateSignature: async () => null,
      sendToMainWindow,
      resetQuitForUpdateState
    }
    type InstallPrototype = {
      performQuitAndInstall: (this: unknown, trigger: string) => Promise<void>
    }
    // SAFETY: this test calls the real method with only the members that path uses.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial host for the install path.
    const perform = (UpdaterInstallExecution.prototype as unknown as InstallPrototype)
      .performQuitAndInstall

    await perform.call(host, 'manual')

    expect(sendToMainWindow).toHaveBeenCalledWith('updater:quitAndInstallAborted')
    expect(resetQuitForUpdateState).toHaveBeenCalledOnce()
  })
})
