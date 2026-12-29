import { shell, type WebContents } from 'electron'
import { normalizeExternalBrowserUrl } from '../../../shared/browser/navigation/browser-url'
import {
  adoptFloatingDragRow,
  floatingDragRowOpenResponse,
  floatingDragRowSupported
} from '../ownership/floating-drag-row-window'
import { isRendererDocumentNavigation } from './renderer-document-navigation'

// Kairo has no privileged mailto recipient; remote documents only open browser URLs.
export function normalizePrivilegedExternalUrl(rawUrl: string): string | null {
  return normalizeExternalBrowserUrl(rawUrl)
}

/** Keep remote documents from inheriting a Kairo window's privileged preload. */
export function installPrivilegedWindowNavigationPolicy(contents: WebContents): void {
  contents.setWindowOpenHandler((details) => {
    const floatingRow = floatingDragRowOpenResponse(contents, details)
    if (floatingRow) {
      return floatingRow
    }
    const { url } = details
    const externalUrl = normalizePrivilegedExternalUrl(url)
    if (externalUrl) {
      void shell.openExternal(externalUrl)
    }
    return { action: 'deny' }
  })

  if (floatingDragRowSupported()) {
    // Every other open is denied above, so any created window is the floating row.
    contents.on('did-create-window', (window, { frameName }) =>
      adoptFloatingDragRow(contents, window, frameName)
    )
  }

  contents.on('will-navigate', (event, url) => {
    // Allow own-document reloads or lazy-chunk recovery silently fails without an unload-prevented signal.
    if (isRendererDocumentNavigation(contents.getURL(), url)) {
      return
    }
    const externalUrl = normalizePrivilegedExternalUrl(url)
    if (externalUrl) {
      void shell.openExternal(externalUrl)
    }
    event.preventDefault()
  })
}
