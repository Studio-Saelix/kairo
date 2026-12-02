import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import type {
  MiotsuProjectCatalog,
  MiotsuProjectState
} from '../../../shared/miotsu/miotsu-issue-types'
import { normalizeMiotsuHttpsUrl } from '../../../shared/miotsu/miotsu-browser-url'
import { display, idText, isRecord, routeText } from './miotsu-model-values'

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
    ref: routeText(project.ref) ?? routeText(value.ref) ?? routeText(value.projectRef),
    key: routeText(project.key) ?? routeText(value.key) ?? routeText(value.projectKey),
    name: display(project.name) ?? display(value.name),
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
    const name = display(entry.name)
    if (id !== null && name !== null) {
      const stateType = display(entry.stateType) ?? display(entry.type)
      entries.push({ id, name, ...(stateType === null ? {} : { stateType }) })
    }
  }
  return entries
}
