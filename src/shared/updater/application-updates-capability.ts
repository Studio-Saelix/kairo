/**
 * Signed auto-update is compiled on only by release builds (`KAIRO_UPDATES_ENABLED=1`). Every other
 * build keeps the manual Linux upgrade UI and never loads electron-updater or its feed.
 */

declare global {
  // Injected by electron.vite.config.ts define; absent in tests and other hosts.
  var KAIRO_UPDATES_ENABLED: boolean | undefined
}

/** Dev builds leave the literal undefined; only an explicit compiled `true` enables the updater. */
export function resolveApplicationUpdatesConfigured(compiled: boolean | undefined): boolean {
  return compiled === true
}

export const APPLICATION_UPDATES_CONFIGURED = resolveApplicationUpdatesConfigured(
  typeof KAIRO_UPDATES_ENABLED === 'undefined' ? undefined : KAIRO_UPDATES_ENABLED
)
