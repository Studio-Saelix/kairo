import { associateBrowserPageAttach } from '../../browser/guest-lifecycle/browser-page-memory'
import {
  DOC_PREVIEW_PARTITION,
  parseDocPreviewUrl
} from '../../../shared/document-preview/doc-preview-scheme'
import { getDocPreviewGrant } from '../../browser/document-preview/doc-preview-grant-registry'
import { parseChromeExtensionUrl } from '../../../shared/browser/extensions/browser-extension-url'
import { isBrowserExtensionSupportEnabled } from '../../browser/extensions/browser-extension-support'
import {
  associateBrowserExtensionSidePanelGuestIfLoaded,
  getBrowserExtensionSessionForProfileIfLoaded,
  isBrowserExtensionEnabledInProfileIfLoaded
} from '../../browser/extensions/browser-extension-runtime-hooks'
import { ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT } from '../electron-emitter-listener-budget'

/** orca-preview is outside normal browser URL admission; require the doc partition and a main-minted user-preview grant. */
export function isAdmissibleDocPreviewAttach(partition: string, src: string): boolean {
  if (partition !== DOC_PREVIEW_PARTITION) {
    return false
  }
  const target = parseDocPreviewUrl(src)
  return target !== null && getDocPreviewGrant(target.grantId) !== null
}

/**
 * Why its own rule: extension pages (options, tabs.create) are not typed URLs, so they attach only
 * in a partition whose extension profile has that extension installed and enabled: a local
 * profile's, or an SSH page's. This-device and doc-preview partitions never qualify.
 */
export function isAdmissibleExtensionPageAttach(profileId: string | null, src: string): boolean {
  const extensionUrl = parseChromeExtensionUrl(src)
  if (!extensionUrl || !profileId || !isBrowserExtensionSupportEnabled()) {
    return false
  }
  // Loaded covers one Settings is still turning on; enabled covers one its profile has yet to load.
  return Boolean(
    getBrowserExtensionSessionForProfileIfLoaded(profileId)?.extensions.getExtension(
      extensionUrl.extensionId
    ) || isBrowserExtensionEnabledInProfileIfLoaded(profileId, extensionUrl.extensionId)
  )
}

export function associateCreatedGuest(_event: Electron.Event, guest: Electron.WebContents): void {
  // Each browser subsystem watches a page's lifetime, so a restore alone passes Node's default 10.
  if (guest.getType() === 'webview') {
    guest.setMaxListeners(ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT)
  }
  associateBrowserPageAttach(guest)
  associateBrowserExtensionSidePanelGuestIfLoaded(guest)
}
