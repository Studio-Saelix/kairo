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
  for (const match of body.matchAll(FENCED_BLOCK)) {
    const structured = structuredFromBlock(match[1])
    if (structured !== null) {
      return structured
    }
  }
  return null
}

/** A recovered verdict is complete only when the fenced block is the findings array itself. */
export function parseFencedFindingsArray(body: string): MiotsuObjectiveEvidenceFinding[] | null {
  for (const match of body.matchAll(FENCED_BLOCK)) {
    const parsed = parseJson(match[1])
    if (!Array.isArray(parsed)) {
      continue
    }
    const structured = parseStructuredFindings(parsed)
    if (structured !== null) {
      return structured
    }
  }
  return null
}

const FENCED_BLOCK = /```(?:json)?\s*([\s\S]*?)```/gi

function structuredFromBlock(content: string): MiotsuObjectiveEvidenceFinding[] | null {
  const parsed = parseJson(content)
  return isRecord(parsed)
    ? parseStructuredFindings(parsed.findings)
    : parseStructuredFindings(parsed)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Prose can add blockers, never resolve or approve anything. A structured array may confirm a
 * prose finding but can never hide one: every prose finding must match an entry with the same id
 * and status, or the review blocks.
 */
export function mergeReviewFindings(
  structured: MiotsuObjectiveEvidenceFinding[] | null,
  body: string
): MiotsuObjectiveEvidenceFinding[] {
  const prose = parseProseFindingsWithoutStructuredBlocks(body, structured)
  if (structured === null) {
    return prose.map((finding) => ({
      id: finding.id ?? 'unrecorded',
      severity: finding.severity,
      status: finding.status,
      summary: finding.summary
    }))
  }
  const merged = [...structured]
  for (const finding of prose) {
    const id = finding.id
    const recorded = id === null ? undefined : structured.find((entry) => sameId(entry.id, id))
    if (recorded !== undefined && coversProseFinding(recorded, finding)) {
      continue
    }
    addUncoveredFinding(merged, finding, recorded)
  }
  return merged
}

type ProseFinding = Readonly<{
  id: string | null
  severity: MiotsuObjectiveEvidenceFinding['severity']
  status: MiotsuObjectiveEvidenceFinding['status']
  explicitSeverity: boolean
  summary: string
}>

function coversProseFinding(
  recorded: MiotsuObjectiveEvidenceFinding,
  prose: ProseFinding
): boolean {
  if (recorded.status !== prose.status) {
    return false
  }
  // A structured non-blocking entry may never downgrade a prose blocking marker.
  return !(
    prose.explicitSeverity &&
    prose.severity === 'blocking' &&
    recorded.severity === 'non_blocking'
  )
}

function addUncoveredFinding(
  merged: MiotsuObjectiveEvidenceFinding[],
  prose: ProseFinding,
  recorded: MiotsuObjectiveEvidenceFinding | undefined
): void {
  const blocks = prose.severity === 'blocking' || prose.id !== null
  const id = prose.id ?? 'unrecorded'
  const summary =
    recorded === undefined
      ? `The review states ${id === 'unrecorded' ? 'a' : `${id}`} finding in prose, but the structured findings array does not record it.`
      : `The review states ${id} is ${prose.status}, but the structured findings array records ${recorded.status}.`
  const finding: MiotsuObjectiveEvidenceFinding = {
    id,
    severity: blocks ? 'blocking' : prose.severity,
    status: blocks ? 'open' : prose.status,
    summary
  }
  if (!merged.some((entry) => entry.id === finding.id && entry.status === finding.status)) {
    merged.push(finding)
  }
}

function parseProseFindingsWithoutStructuredBlocks(
  body: string,
  structured: MiotsuObjectiveEvidenceFinding[] | null
): ProseFinding[] {
  return parseProseFindings(
    body.replace(FENCED_BLOCK, (block, content: string) =>
      structuredFromBlock(content) === null ? block : ' '
    ),
    structured?.map((finding) => finding.id) ?? []
  )
}

const SEVERITY_AT_START = /^(?:finding\s+)?(non[\s_-]?blocking|blocking)\b/i
const SEVERITY = /\b(non[\s_-]?blocking|blocking)\b/i
const STATUS = /\b(unresolved|open|resolved|closed|fixed)\b/i
const CONVENTIONAL_FINDING_ID = /\b(?:F|B|REV|FINDING)[\s_-]?\d+\b/gi
const NEGATED_MARKER =
  /^(?:(?:findings?|blockers?|issues?|problems?)\s*[:\u2014-]?\s*)?(?:none|nothing|zero|n\/a)\b|^(?:no|zero)\s+(?:open\s+)?(?:blocking\s+)?(?:findings?|blockers?|issues?|problems?)\b/i

/** Real worker reports carry findings in prose; none of those markers may be dropped. */
function parseProseFindings(body: string, knownIds: readonly string[]): ProseFinding[] {
  const findings: ProseFinding[] = []
  for (const rawLine of body.split('\n')) {
    const line = normalizeFindingLine(rawLine)
    if (line.length === 0) {
      continue
    }
    const ids = namedFindingIds(line, knownIds)
    if (ids.length === 0 && !SEVERITY_AT_START.test(line)) {
      continue
    }
    const severityMatch = SEVERITY.exec(line)
    const statusMatch = STATUS.exec(line)
    if (ids.length === 0 && isNegatedMarker(line, severityMatch, statusMatch)) {
      continue
    }
    const severity =
      severityMatch !== null && severityMatch[1].toLowerCase().startsWith('non')
        ? 'non_blocking'
        : 'blocking'
    const status = proseStatus(line, statusMatch)
    const summary = line
    if (ids.length === 0) {
      findings.push({
        id: null,
        severity,
        status,
        explicitSeverity: severityMatch !== null,
        summary
      })
      continue
    }
    for (const id of ids) {
      findings.push({ id, severity, status, explicitSeverity: severityMatch !== null, summary })
    }
  }
  return findings
}

function proseStatus(
  line: string,
  match: RegExpExecArray | null
): MiotsuObjectiveEvidenceFinding['status'] {
  if (match === null) {
    return 'open'
  }
  const word = match[1].toLowerCase()
  const before = line.slice(0, match.index)
  const negated = /(?:\bnot|\bnever|\bun)\s*$/i.test(before)
  if (word === 'open' || word === 'unresolved') {
    return negated ? 'resolved' : 'open'
  }
  return negated ? 'open' : 'resolved'
}

function isNegatedMarker(
  line: string,
  severityMatch: RegExpExecArray | null,
  statusMatch: RegExpExecArray | null
): boolean {
  if (severityMatch === null || statusMatch !== null) {
    return false
  }
  return NEGATED_MARKER.test(line.slice(severityMatch.index + severityMatch[0].length).trim())
}

/** Known structured ids are authoritative; prose-only reports fall back to the F1/F-1 convention. */
function namedFindingIds(line: string, knownIds: readonly string[]): string[] {
  const ids = new Set<string>()
  for (const id of knownIds) {
    if (new RegExp(`\\b${escapeRegExp(id)}\\b`, 'i').test(line)) {
      ids.add(id)
    }
  }
  for (const match of line.matchAll(CONVENTIONAL_FINDING_ID)) {
    ids.add(match[0])
  }
  return [...ids]
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sameId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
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
