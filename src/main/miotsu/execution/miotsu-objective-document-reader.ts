import type {
  MiotsuObjectiveDocument,
  MiotsuObjectiveIssueRef,
  MiotsuObjectiveNode,
  MiotsuObjectiveNodeReadiness,
  MiotsuObjectiveNodeRole
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  boundedText,
  nonNegativeInteger,
  optionalTimestamp,
  textIn,
  isRecord
} from './miotsu-objective-model-values'

const NODE_READINESS: ReadonlySet<string> = new Set([
  'completed',
  'canceled',
  'ready',
  'blocked',
  'executing',
  'invalid'
])
const NODE_ROLES: ReadonlySet<string> = new Set(['target', 'prerequisite'])
const NODE_STATE_TYPES: ReadonlySet<string> = new Set([
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
  'unknown'
])
const CONTEXT_LINKS: ReadonlySet<string> = new Set(['relates', 'duplicates', 'child'])
const MAX_NODES = 2000

export function readObjectiveDocument(value: unknown): MiotsuObjectiveDocument | null {
  if (!isRecord(value) || value.schemaVersion !== 1) {
    return null
  }
  const graphVersion = boundedText(value.graphVersion, 200)
  if (graphVersion === null) {
    return null
  }
  const nodes = readNodes(value.nodes)
  const targets = readIssueRefs(value.targets)
  const layers = layerArray(value.layers)
  const ready = numberArray(value.ready)
  const completed = numberArray(value.completed)
  const canceled = numberArray(value.canceled)
  const blocked = blockedArray(value.blocked)
  const invalid = invalidArray(value.invalid)
  const context = contextArray(value.context)
  const warnings = noticeArray(value.warnings)
  const errors = noticeArray(value.errors)
  const previewedAt = optionalTimestamp(value.previewedAt)
  if (
    nodes === null ||
    targets === null ||
    layers === null ||
    ready === null ||
    completed === null ||
    canceled === null ||
    blocked === null ||
    invalid === null ||
    context === null ||
    warnings === null ||
    errors === null ||
    previewedAt === undefined
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    graphVersion,
    ...(previewedAt === null ? {} : { previewedAt }),
    nodes,
    targets,
    layers,
    ready,
    blocked,
    completed,
    canceled,
    invalid,
    context,
    warnings,
    errors
  }
}

function readNodes(value: unknown): MiotsuObjectiveNode[] | null {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null
  }
  const nodes: MiotsuObjectiveNode[] = []
  const seen = new Set<number>()
  for (const item of value) {
    const node = readNode(item)
    if (node === null || seen.has(node.issueId)) {
      return null
    }
    seen.add(node.issueId)
    nodes.push(node)
  }
  return nodes
}

function readNode(value: unknown): MiotsuObjectiveNode | null {
  if (!isRecord(value)) {
    return null
  }
  const issueId = nonNegativeInteger(value.issueId)
  const identifier = boundedText(value.identifier, 100)
  const number = nonNegativeInteger(value.number)
  const title = typeof value.title === 'string' ? value.title : null
  const projectKey =
    typeof value.projectKey === 'string' && value.projectKey.length <= 100 ? value.projectKey : null
  const stateType = textIn<
    'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | 'unknown'
  >(value.stateType, NODE_STATE_TYPES)
  const statusName = typeof value.statusName === 'string' ? value.statusName : null
  const role = textIn<MiotsuObjectiveNodeRole>(value.role, NODE_ROLES)
  const readiness = textIn<MiotsuObjectiveNodeReadiness>(value.readiness, NODE_READINESS)
  const dependsOn = numberArray(value.dependsOn)
  const duplicateOf = value.duplicateOf === undefined ? null : nonNegativeInteger(value.duplicateOf)
  const invalidReason =
    value.invalidReason === undefined ? null : boundedText(value.invalidReason, 2000)
  if (
    issueId === null ||
    identifier === null ||
    number === null ||
    title === null ||
    projectKey === null ||
    stateType === null ||
    statusName === null ||
    role === null ||
    readiness === null ||
    dependsOn === null ||
    (value.duplicateOf !== undefined && duplicateOf === null) ||
    (value.invalidReason !== undefined && invalidReason === null)
  ) {
    return null
  }
  return {
    issueId,
    identifier,
    number,
    title,
    projectKey,
    stateType,
    statusName,
    role,
    readiness,
    dependsOn,
    ...(duplicateOf === null ? {} : { duplicateOf }),
    ...(invalidReason === null ? {} : { invalidReason })
  }
}

function readIssueRefs(value: unknown): MiotsuObjectiveIssueRef[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_NODES) {
    return null
  }
  const refs: MiotsuObjectiveIssueRef[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const issueId = nonNegativeInteger(item.issueId)
    const identifier = boundedText(item.identifier, 100)
    const number = nonNegativeInteger(item.number)
    if (issueId === null || identifier === null || number === null) {
      return null
    }
    refs.push({ issueId, identifier, number })
  }
  return refs
}

function numberArray(value: unknown): number[] | null {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null
  }
  const result: number[] = []
  for (const entry of value) {
    const number = nonNegativeInteger(entry)
    if (number === null) {
      return null
    }
    result.push(number)
  }
  return result
}

function layerArray(value: unknown): number[][] | null {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null
  }
  const layers: number[][] = []
  for (const layer of value) {
    const entries = numberArray(layer)
    if (entries === null) {
      return null
    }
    layers.push(entries)
  }
  return layers
}

function blockedArray(value: unknown): { issueId: number; blockedBy: number[] }[] | null {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null
  }
  const result: { issueId: number; blockedBy: number[] }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const issueId = nonNegativeInteger(item.issueId)
    const blockedBy = numberArray(item.blockedBy)
    if (issueId === null || blockedBy === null) {
      return null
    }
    result.push({ issueId, blockedBy })
  }
  return result
}

function invalidArray(value: unknown): { issueId: number; reason: string }[] | null {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null
  }
  const result: { issueId: number; reason: string }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const issueId = nonNegativeInteger(item.issueId)
    const reason = boundedText(item.reason, 2000)
    if (issueId === null || reason === null) {
      return null
    }
    result.push({ issueId, reason })
  }
  return result
}

function contextArray(
  value: unknown
): { issueId: number; link: 'relates' | 'duplicates' | 'child' }[] | null {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null
  }
  const result: { issueId: number; link: 'relates' | 'duplicates' | 'child' }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const issueId = nonNegativeInteger(item.issueId)
    const link = textIn<'relates' | 'duplicates' | 'child'>(item.link, CONTEXT_LINKS)
    if (issueId === null || link === null) {
      return null
    }
    result.push({ issueId, link })
  }
  return result
}

function noticeArray(value: unknown): { code: string; message: string }[] | null {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_NODES) {
    return null
  }
  const result: { code: string; message: string }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const code = boundedText(item.code, 200)
    const message = boundedText(item.message, 4000)
    if (code === null || message === null) {
      return null
    }
    result.push({ code, message })
  }
  return result
}
