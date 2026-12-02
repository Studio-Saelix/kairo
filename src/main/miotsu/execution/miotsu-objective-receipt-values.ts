import { createHash } from 'node:crypto'
import type { MiotsuObjectiveRunResult } from '../../../shared/miotsu/miotsu-objective-evidence-types'
import {
  isSignedMiotsuUrl,
  redactMiotsuSecretText
} from '../../../shared/miotsu/miotsu-secret-redaction'
import type { MiotsuReceiptBuild, MiotsuReceiptRefusalCode } from './miotsu-objective-receipt'

/** Stable across retries and restarts; a changed result is a new logical receipt. */
export function miotsuReceiptId(
  executionRef: string,
  revision: number,
  result: MiotsuObjectiveRunResult
): string {
  const digest = createHash('sha256')
    .update(executionRef)
    .update('\u0000')
    .update(String(revision))
    .update('\u0000')
    .update(canonicalJson(result))
    .digest('hex')
  return `rcpt_${digest.slice(0, 32)}`
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The checked object shape is the canonical JSON encoder input.
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  return value === undefined ? 'null' : JSON.stringify(value)
}

export function containsSecretLike(value: unknown): boolean {
  if (typeof value === 'string') {
    return redactMiotsuSecretText(value) !== value
  }
  if (Array.isArray(value)) {
    return value.some(containsSecretLike)
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).some(containsSecretLike)
  }
  return false
}

export function containsSignedUrl(value: unknown): boolean {
  if (typeof value === 'string') {
    return redactMiotsuSecretText(value) !== value && isSignedMiotsuUrl(value)
  }
  if (Array.isArray(value)) {
    return value.some(containsSignedUrl)
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).some(containsSignedUrl)
  }
  return false
}

export function urlNamesRepository(url: string, repository: string): boolean {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/\/+/g, '/')
    return path === `/${repository}` || path.startsWith(`/${repository}/`)
  } catch {
    return false
  }
}

export function isSha(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{7,64}$/.test(value)
}

export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      value.length <= 2000
    )
  } catch {
    return false
  }
}

export function isRfc3339(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  )
}

export function isPositive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

export function refuse(code: MiotsuReceiptRefusalCode, message: string): MiotsuReceiptBuild {
  return { ok: false, code, message }
}
