import { ARTIFACT_PREVIEW_PARTITION } from '../../../shared/artifacts/artifact-preview-partition'
import { ORCA_BROWSER_GUEST_WEB_PREFERENCES } from '../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function isArtifactPreviewPartition(partition: string): boolean {
  return partition === ARTIFACT_PREVIEW_PARTITION
}

/** Renderer markup is a request: only this partition, and only a page origin, reaches the guest. */
export function isAdmissibleArtifactPreviewAttach(partition: string, src: string): boolean {
  if (!isArtifactPreviewPartition(partition)) {
    return false
  }
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return false
  } // Published pages are https; loopback http exists only for a local cloud dev server.
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
}

/** Drops every renderer preference, then pins the isolated, preload-free artifact guest. */
export function hardenArtifactPreviewGuestPreferences(
  webPreferences: Electron.WebPreferences,
  partition: string
): void {
  for (const key of Object.keys(webPreferences)) {
    Reflect.deleteProperty(webPreferences, key)
  }
  Object.assign(webPreferences, ORCA_BROWSER_GUEST_WEB_PREFERENCES, {
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    javascript: true,
    plugins: false,
    spellcheck: false,
    // A published page must not block the app behind an alert/confirm dialog.
    disableDialogs: true,
    enableBlinkFeatures: '',
    disableBlinkFeatures: ''
  } satisfies Electron.WebPreferences)
}
