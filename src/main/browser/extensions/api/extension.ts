import { z } from 'zod'
import {
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace
} from '../api-runtime/browser-extension-namespace-registry'

/** Electron's chrome.extension lacks these; Kairo loads extensions without file or incognito access. */
export function registerExtensionNamespace(): void {
  registerBrowserExtensionNamespace('extension', {
    methods: {
      isAllowedFileSchemeAccess: defineBrowserExtensionMethod(z.tuple([]), () => false),
      isAllowedIncognitoAccess: defineBrowserExtensionMethod(z.tuple([]), () => false)
    },
    events: []
  })
}
