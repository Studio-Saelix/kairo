import type { LinuxPackageType } from '../../../../../shared/updater/update-status-types'

export type ManualUpdateCopy = {
  titleKey: string
  titleFallback: string
  statusKey: string
  statusFallback: string
}

const APPIMAGE: ManualUpdateCopy = {
  titleKey: 'settings.general.about.manualUpgradeAppImage',
  titleFallback:
    'This build does not check for updates. Download a newer Kairo AppImage from the release page and replace this one.',
  statusKey: 'settings.general.about.manualUpgradeStatusAppImage',
  statusFallback:
    'Updates are installed by downloading the AppImage from the release page; this build does not check for them.'
}

const DEB: ManualUpdateCopy = {
  titleKey: 'settings.general.about.manualUpgradeDeb',
  titleFallback:
    'This build does not check for updates. Download the newer Kairo deb package from the release page and install it with your package manager.',
  statusKey: 'settings.general.about.manualUpgradeStatusDeb',
  statusFallback: 'Updates are installed from the deb package; this build does not check for them.'
}

const RPM: ManualUpdateCopy = {
  titleKey: 'settings.general.about.manualUpgradeRpm',
  titleFallback:
    'This build does not check for updates. Download the newer Kairo rpm package from the release page and install it with your package manager.',
  statusKey: 'settings.general.about.manualUpgradeStatusRpm',
  statusFallback: 'Updates are installed from the rpm package; this build does not check for them.'
}

const GENERIC: ManualUpdateCopy = {
  titleKey: 'settings.general.about.manualUpgrade',
  titleFallback:
    'This build does not check for updates. Install newer Kairo versions from the release page.',
  statusKey: 'settings.general.about.manualUpgradeStatus',
  statusFallback: 'Updates are installed from the release page; this build does not check for them.'
}

/** Pick manual-upgrade copy from the packaged build's own package-type marker. */
export function manualUpdateCopy(
  packageType: LinuxPackageType | null | undefined
): ManualUpdateCopy {
  switch (packageType) {
    case 'non-root':
      return APPIMAGE
    case 'deb':
      return DEB
    case 'rpm':
      return RPM
    case 'unusable':
    case null:
    case undefined:
      return GENERIC
  }
}
