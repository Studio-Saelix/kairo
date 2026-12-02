/** The renderer prepared for quit before invoking; release it when the pending download changed. */
export function abortStaleInstall(host: {
  sendToMainWindow: (channel: string) => void
  resetQuitForUpdateState: () => void
}): void {
  host.sendToMainWindow('updater:quitAndInstallAborted')
  host.resetQuitForUpdateState()
}
