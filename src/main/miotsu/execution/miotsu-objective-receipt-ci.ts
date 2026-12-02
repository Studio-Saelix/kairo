import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuReceiptRefusalCode } from './miotsu-objective-receipt'
import { isHttpsUrl } from './miotsu-objective-receipt-values'

export type MiotsuReceiptCiCheck =
  | { ok: true; ciRefs: string[] }
  | { ok: false; code: MiotsuReceiptRefusalCode; message: string }

export function validateMiotsuReceiptChecks(
  objective: MiotsuObjectiveRecord,
  result: MiotsuObjectiveRunResult
): MiotsuReceiptCiCheck {
  const checks = result.checks ?? []
  for (const check of checks) {
    if (check.url !== undefined && !isHttpsUrl(check.url)) {
      return refuse('invalid_value', 'A recorded check URL must be HTTPS.')
    }
    if (
      check.headSha !== undefined &&
      result.implementationSha !== undefined &&
      check.headSha !== result.implementationSha
    ) {
      return refuse(
        'sha_mismatch',
        `Check ${check.name} was recorded for ${check.headSha}, not the implementation SHA.`
      )
    }
  }
  const ciRefs = checks.flatMap((check) =>
    check.status === 'passed' && check.url !== undefined ? [check.url] : []
  )
  if (result.outcome === 'completed' && objective.verification.requireCi && ciRefs.length === 0) {
    return refuse('ci_required', 'The objective requires a passed CI check, and none was recorded.')
  }
  for (const url of result.ciRefs ?? []) {
    if (!isHttpsUrl(url)) {
      return refuse('invalid_value', 'CI references must be HTTPS URLs.')
    }
    const check = checks.find((entry) => entry.status === 'passed' && entry.url === url)
    if (check === undefined) {
      return refuse(
        'ci_unverified',
        `CI reference ${url} is not a passed check Kairo recorded for this run.`
      )
    }
    if (
      result.implementationSha !== undefined &&
      (check.headSha === undefined || check.headSha !== result.implementationSha)
    ) {
      return refuse(
        'ci_unverified',
        `CI reference ${url} was not recorded at the implementation SHA.`
      )
    }
  }
  return { ok: true, ciRefs }
}

function refuse(
  code: MiotsuReceiptRefusalCode,
  message: string
): Extract<MiotsuReceiptCiCheck, { ok: false }> {
  return { ok: false, code, message }
}
