import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { getLinuxPackageType } from './linux-update-package-type'

export type LinuxPackageInstallRefusal = {
  status?: UpdateStatus
}

/**
 * A .deb/.rpm install needs a package manager and elevation, so Kairo hands it to the user;
 * an unusable package marker must likewise never reach the native AppImage install path.
 */
export function getLinuxPackageInstallRefusal(version: string): LinuxPackageInstallRefusal | null {
  const packageType = getLinuxPackageType()
  if (packageType === 'deb' || packageType === 'rpm') {
    recordUpdaterLifecycle('linux_package_manual_install_required', {
      packageType,
      version: version || null
    })
    return {}
  }
  if (packageType === 'unusable') {
    recordUpdaterLifecycle(
      'linux_package_marker_unusable',
      { version: version || null },
      { level: 'warn', message: 'Linux package marker is unusable; native install blocked' }
    )
    return {
      status: {
        state: 'error',
        ...updaterCodedMessage('linuxPackageMarkerUnusable'),
        ...(version ? { version } : {})
      }
    }
  }
  return null
}
