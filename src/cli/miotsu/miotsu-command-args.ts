import type { MiotsuCredentialError } from '../../shared/miotsu/miotsu-credential-types'
import { getOptionalPositiveIntegerFlag, getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export type Flags = Map<string, string | boolean>

export function stringArg(flags: Flags, name: string, key = name): Record<string, string> {
  const value = getOptionalStringFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

export function numberArg(flags: Flags, name: string, key = name): Record<string, number> {
  const value = getOptionalPositiveIntegerFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

export function listArg(flags: Flags, name: string, key = name): Record<string, string[]> {
  const value = getOptionalStringFlag(flags, name)
  if (value === undefined) {
    return {}
  }
  const items = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return items.length === 0 ? {} : { [key]: items }
}

export function selection(flags: Flags): {
  installationId?: string
  apiOrigin?: string
  account?: string
} {
  return {
    ...stringArg(flags, 'installation', 'installationId'),
    ...stringArg(flags, 'origin', 'apiOrigin'),
    ...stringArg(flags, 'account')
  }
}

export function throwOnFailure(
  result: { ok: true } | { ok: false; error: MiotsuCredentialError }
): void {
  if (!result.ok) {
    const { status, detail, retryable, currentVersion, retryAfterSeconds } = result.error
    const message =
      retryAfterSeconds === undefined
        ? result.error.message
        : `${result.error.message} Retry after ${retryAfterSeconds} seconds.`
    throw new RuntimeClientError(result.error.code, message, {
      ...(status === undefined ? {} : { status }),
      ...(detail === undefined ? {} : { detail }),
      ...(retryable === undefined ? {} : { retryable }),
      ...(currentVersion === undefined ? {} : { currentVersion }),
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds })
    })
  }
}
