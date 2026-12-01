import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import type {
  MiotsuProjectCatalog,
  MiotsuProjectState
} from '../../../shared/miotsu/miotsu-issue-types'
import { normalizeMiotsuHttpsUrl } from './miotsu-issue-url'

export function parseMiotsuProject(
  value: unknown,
  manifest: SaelixConnectManifest
): MiotsuProjectCatalog | null {
  if (!isRecord(value)) {
    return null
  }
  const project = isRecord(value.project) ? value.project : value
  return {
    id: idText(project.id ?? value.projectId),
    ref: text(project.ref) ?? text(value.ref),
    key: text(project.key) ?? text(value.key),
    name: text(project.name) ?? text(value.name),
    states: readCatalogEntries(value.states ?? project.states ?? value.columns ?? project.columns),
    labels: readCatalogEntries(value.labels ?? project.labels),
    issueTypes: readCatalogEntries(
      value.issueTypes ?? project.issueTypes ?? value.types ?? project.types
    ),
    webUrl: normalizeMiotsuHttpsUrl(value.webUrl ?? project.webUrl, {
      webOrigin: manifest.web.baseUrl
    })
  }
}

function readCatalogEntries(value: unknown): readonly MiotsuProjectState[] {
  if (!Array.isArray(value)) {
    return []
  }
  const entries: MiotsuProjectState[] = []
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue
    }
    const id = idText(entry.id)
    const name = text(entry.name)
    if (id !== null && name !== null) {
      entries.push({ id, name })
    }
  }
  return entries
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function idText(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return String(value)
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
