import { UPDATER_FAILURE_MESSAGES } from './updater-failure-message-table'
export { getReleaseChannelLabel } from './updater-release-channel-label'
import type { LinuxPackageCommandUnavailableReason } from '../../../../shared/updater/update-status-types'
import type { UpdaterFailureCode } from '../../../../shared/updater/updater-failure-copy'

const COMMAND_UNAVAILABLE_CODES: Record<LinuxPackageCommandUnavailableReason, UpdaterFailureCode> =
  {
    'no-sudo': 'linuxPackageNoSudo',
    'no-package-manager': 'linuxPackageNoPackageManager'
  }

function isUpdaterFailureCode(code: unknown): code is UpdaterFailureCode {
  return typeof code === 'string' && Object.hasOwn(UPDATER_FAILURE_MESSAGES, code)
}

function codedText(code: unknown, params: unknown): string | null {
  if (!isUpdaterFailureCode(code)) {
    return null
  }
  const values: Record<string, unknown> =
    typeof params === 'object' && params !== null ? Object.fromEntries(Object.entries(params)) : {}
  return UPDATER_FAILURE_MESSAGES[code](
    (name) => (typeof values[name] === 'string' ? values[name] : null),
    (name) => (typeof values[name] === 'number' ? values[name] : null)
  )
}

/** Updater message text: known codes translate; unknown codes and older hosts keep the English message. */
export function updaterMessageText(source: {
  message: string
  messageCode?: unknown
  messageParams?: unknown
}): string {
  return codedText(source.messageCode, source.messageParams) ?? source.message
}

/** True when the message's code resolved to copy (prose), false when it falls back to raw text. */
export function hasTranslatedUpdaterMessage(source: {
  messageCode?: unknown
  messageParams?: unknown
}): boolean {
  return codedText(source.messageCode, source.messageParams) !== null
}

/** The install-instructions result already names its reason; unknown reasons keep main's English. */
export function linuxPackageCommandUnavailableText(instructions: {
  reason: LinuxPackageCommandUnavailableReason
  message: string
}): string {
  return (
    codedText(
      Object.hasOwn(COMMAND_UNAVAILABLE_CODES, instructions.reason)
        ? COMMAND_UNAVAILABLE_CODES[instructions.reason]
        : undefined,
      undefined
    ) ?? instructions.message
  )
}
