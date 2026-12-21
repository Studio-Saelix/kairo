import { KAIRO_CLOUD_CONFIGURED, resolveKairoCloudApiUrl } from '../../../shared/kairo-cloud-policy'

/** Where a skill or bot package may be downloaded from; a dev build adds the configured test origins. */
export function skillPackageDownloadOrigins(
  allowConfiguredOrigins: boolean,
  packaged = !allowConfiguredOrigins
): string[] {
  const origins = ['https://storage.googleapis.com']
  if (KAIRO_CLOUD_CONFIGURED) {
    origins.push(resolveKairoCloudApiUrl(process.env, packaged))
  }
  if (allowConfiguredOrigins && process.env.ORCA_SKILL_PACKAGE_DOWNLOAD_ORIGINS) {
    origins.push(
      ...process.env.ORCA_SKILL_PACKAGE_DOWNLOAD_ORIGINS.split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    )
  }
  return [...new Set(origins)]
}
