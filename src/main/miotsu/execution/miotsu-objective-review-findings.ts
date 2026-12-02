import type { MiotsuObjectiveEvidenceFinding } from '../../../shared/miotsu/miotsu-objective-types'

/** A findings array is trusted only when every entry has an id, a severity, a status and text. */
export function parseStructuredFindings(value: unknown): MiotsuObjectiveEvidenceFinding[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const findings: MiotsuObjectiveEvidenceFinding[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length === 0) {
      return null
    }
    const summary =
      typeof entry.text === 'string'
        ? entry.text
        : typeof entry.summary === 'string'
          ? entry.summary
          : null
    const severity = structuredSeverity(entry.severity)
    const status = structuredStatus(entry.status)
    if (summary === null || severity === null || status === null) {
      return null
    }
    findings.push({
      id: entry.id,
      severity,
      status,
      summary,
      ...(typeof entry.acceptedBy === 'string' && entry.acceptedBy.length > 0
        ? { acceptedBy: entry.acceptedBy }
        : {}),
      ...(typeof entry.acceptedReason === 'string' ? { acceptedReason: entry.acceptedReason } : {})
    })
  }
  return findings
}

function structuredSeverity(value: unknown): MiotsuObjectiveEvidenceFinding['severity'] | null {
  if (typeof value !== 'string') {
    return null
  }
  const normalized = value.toLowerCase().replace(/[\s-]+/g, '_')
  return normalized === 'blocking' || normalized === 'non_blocking' ? normalized : null
}

function structuredStatus(value: unknown): MiotsuObjectiveEvidenceFinding['status'] | null {
  if (typeof value !== 'string') {
    return null
  }
  const normalized = value.toLowerCase()
  return normalized === 'open' || normalized === 'resolved' ? normalized : null
}

/** The Task asks for a fenced JSON block; parse it before treating prose as a verdict. */
export function parseStructuredFindingsFromText(
  body: string
): MiotsuObjectiveEvidenceFinding[] | null {
  for (const match of body.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const parsed = parseJson(match[1])
    const structured = isRecord(parsed)
      ? parseStructuredFindings(parsed.findings)
      : parseStructuredFindings(parsed)
    if (structured !== null) {
      return structured
    }
  }
  return null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Prose is only a fallback: it can add blockers, never resolve or approve anything. */
export function failClosedFindings(body: string): MiotsuObjectiveEvidenceFinding[] {
  const { findings, unparsedMarker } = parseFindingsFromText(body)
  if (!unparsedMarker) {
    return findings
  }
  return [
    ...findings,
    {
      id: 'unrecorded',
      severity: 'blocking',
      status: 'open',
      summary:
        'The review mentions a finding in prose without recording a structured findings array.'
    }
  ]
}

const FINDING_LINE =
  /^(?:finding\s+)?([A-Za-z][\w.-]*)\s*(?:[:.,|]\s*)?(?:[—–-]\s*)?(blocking|non[\s_-]?blocking)\s*(?:[:.,|]\s*)?(?:[—–-]\s*)?(open|resolved)\b\s*(?:[:|—–-]\s*)?(.*)$/i

const FINDING_MARKER = /\b(?:blocking|non[\s_-]?blocking)\b[\s,|:—–-]*\b(?:open|resolved)\b/i

/** Real worker reports carry findings in prose; none of those markers may be dropped. */
function parseFindingsFromText(body: string): {
  findings: MiotsuObjectiveEvidenceFinding[]
  unparsedMarker: boolean
} {
  const findings: MiotsuObjectiveEvidenceFinding[] = []
  let unparsedMarker = false
  for (const rawLine of body.split('\n')) {
    const line = normalizeFindingLine(rawLine)
    const match = FINDING_LINE.exec(line)
    if (match === null) {
      unparsedMarker = unparsedMarker || FINDING_MARKER.test(line)
      continue
    }
    findings.push({
      id: match[1],
      severity: match[2].toLowerCase().startsWith('non') ? 'non_blocking' : 'blocking',
      status: match[3].toLowerCase() === 'resolved' ? 'resolved' : 'open',
      summary: match[4].trim()
    })
  }
  const accepted =
    /^\s*accepted(?:\s+finding)?\s+([A-Za-z][\w.-]*)\s+by\s+([^\s:—-]+)\s*[:—-]\s*(.+)$/gim
  for (const match of body.matchAll(accepted)) {
    const finding = findings.find((entry) => entry.id === match[1])
    if (finding !== undefined) {
      findings[findings.indexOf(finding)] = {
        ...finding,
        acceptedBy: match[2],
        acceptedReason: match[3].trim()
      }
    }
  }
  return { findings, unparsedMarker }
}

/** Strip list numbers, emphasis, code ticks, quotes and brackets so every common format matches. */
function normalizeFindingLine(raw: string): string {
  return raw
    .replace(/^\s*(?:>\s*)?(?:[-*+]\s+|\d+[.)]\s+)?/, '')
    .replace(/[`*_~]/g, '')
    .replace(/[[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
