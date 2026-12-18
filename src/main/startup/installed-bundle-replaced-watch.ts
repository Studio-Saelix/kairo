import { app } from 'electron'
import { mainWindow } from '../window/app-window-registry'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  showMainWindowFromTray,
  showMessageBoxOnMainWindow
} from './main-window/main-window-actions'
import { readInstalledBundleChange } from './quit/installed-bundle-replacement'
import { installedBundleRestart, isQuittingOrUpdating } from './quit/installed-bundle-restart'

export function startInstalledBundleReplacedWatch(fallbackMs: number): void {
  if (!app.isPackaged) {
    return
  }
  runAfterFirstWindowShown(() => {
    void import('./quit/installed-bundle-replaced-prompt')
      .then(({ createInstalledBundleReplacedWatch }) => {
        const watch = createInstalledBundleReplacedWatch({
          readChange: readInstalledBundleChange,
          isQuitting: isQuittingOrUpdating,
          showMessageBox: (options) => {
            const win = mainWindow()
            if (win && !win.isDestroyed()) {
              showMainWindowFromTray()
            }
            return showMessageBoxOnMainWindow(options)
          },
          restart: () => {
            // Shares the renderer-exit relaunch guard so accepting during its quit cannot register twice.
            void installedBundleRestart.requestRestart().catch((error: unknown) => {
              console.warn('[app] Failed to restart for replaced bundle:', error)
            })
          },
          recordBreadcrumb: (change) =>
            recordDurableCrashBreadcrumb('installed_bundle_replaced', {
              runningVersion: change.runningVersion,
              installedVersion: change.installedVersion
            })
        })
        app.on('browser-window-focus', watch.onAppFocused)
      })
      .catch((error: unknown) =>
        console.warn('[startup] Could not load installed bundle replaced watch:', error)
      )
  }, fallbackMs)
}
