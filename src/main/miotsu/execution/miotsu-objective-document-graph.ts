import type {
  MiotsuObjectiveDocument,
  MiotsuObjectiveNode
} from '../../../shared/miotsu/miotsu-objective-types'
import { boundedText, isRecord } from './miotsu-objective-model-values'

const MAX_DEPTH = 100

export function readSource(value: unknown): MiotsuObjectiveDocument['source'] | null {
  if (!isRecord(value)) {
    return null
  }
  const projectKey = boundedText(value.projectKey, 100)
  const actorId = boundedText(value.actorId, 200)
  return projectKey === null || actorId === null ? null : { projectKey, actorId }
}

/** The published schema caps graph depth, not the number of nodes or references. */
export function depthExceedsLimit(nodes: readonly MiotsuObjectiveNode[]): boolean {
  const byId = new Map(nodes.map((node) => [node.issueId, node]))
  const depths = new Map<number, number>()
  const visiting = new Set<number>()
  const depthOf = (issueId: number): number => {
    const known = depths.get(issueId)
    if (known !== undefined) {
      return known
    }
    if (visiting.has(issueId)) {
      return MAX_DEPTH + 1
    }
    const node = byId.get(issueId)
    if (node === undefined) {
      return 0
    }
    visiting.add(issueId)
    let depth = 0
    for (const dependency of node.dependsOn) {
      depth = Math.max(depth, depthOf(dependency) + 1)
    }
    visiting.delete(issueId)
    depths.set(issueId, depth)
    return depth
  }
  return nodes.some((node) => depthOf(node.issueId) > MAX_DEPTH)
}
