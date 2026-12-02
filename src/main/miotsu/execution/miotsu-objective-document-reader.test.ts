import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMiotsuObjective } from './miotsu-objective-model'
import { readObjectiveDocument } from './miotsu-objective-document-reader'

// Miotsu's published fixtures at 375ba267; the consumer is tested against the producer's shape.
const FIXTURES = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'shared',
  'saelix-connect',
  '__fixtures__',
  'valid'
)

function published(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))
}

describe('objective document reader', () => {
  it('parses the published objective and document fixtures through the real reader', () => {
    const objective = parseMiotsuObjective(published('objective.json'))
    expect(objective).not.toBeNull()
    expect(objective?.document.targets).toEqual([{ issueId: 42, identifier: 'MKT-42', number: 42 }])
    expect(objective?.document.nodes.map((node) => node.issueId)).toEqual([43, 42])

    const document = readObjectiveDocument(published('objective-document.json'))
    expect(document).not.toBeNull()
    expect(document?.graphVersion).toMatch(/^8f14e45fceea167a/)
    expect(document?.targets).toEqual([{ issueId: 42, identifier: 'MKT-42', number: 42 }])
    expect(document?.nodes.find((node) => node.issueId === 42)?.dependsOn).toEqual([43])
  })

  it('accepts the unbounded title and statusName the profile publishes', () => {
    const document = readObjectiveDocument({
      schemaVersion: 1,
      graphVersion: 'graph',
      previewedAt: '2026-12-02T09:00:00Z',
      source: { projectKey: 'MKT', actorId: 'user-7' },
      targets: [{ issueId: 1, identifier: 'MKT-1', number: 1 }],
      nodes: [
        {
          issueId: 1,
          identifier: 'MKT-1',
          number: 1,
          title: 't'.repeat(10_000),
          projectKey: 'MKT',
          stateType: 'started',
          statusName: 's'.repeat(10_000),
          role: 'target',
          readiness: 'ready',
          dependsOn: []
        }
      ],
      layers: [[1]],
      ready: [1],
      blocked: [],
      completed: [],
      canceled: [],
      invalid: [],
      context: [],
      warnings: [],
      errors: []
    })
    expect(document?.nodes[0]?.title).toHaveLength(10_000)
    expect(document?.nodes[0]?.statusName).toHaveLength(10_000)
  })

  it('does not impose array, identifier or duplicate caps the profile does not publish', () => {
    const base = {
      schemaVersion: 1,
      graphVersion: 'graph',
      previewedAt: '2026-12-02T09:00:00Z',
      source: { projectKey: 'MKT', actorId: 'user-7' },
      nodes: [
        {
          issueId: 1,
          identifier: 'MKT-1',
          number: 1,
          title: 'One',
          projectKey: 'MKT',
          stateType: 'started',
          statusName: 'In Progress',
          role: 'target',
          readiness: 'ready',
          dependsOn: []
        }
      ],
      layers: [[1]],
      ready: [1],
      blocked: [],
      completed: [],
      canceled: [],
      invalid: [],
      context: [],
      warnings: [],
      errors: []
    }
    const targets = Array.from({ length: 2001 }, (_, index) => ({
      issueId: index,
      identifier: `MKT-${index}`,
      number: index
    }))
    expect(readObjectiveDocument({ ...base, targets })?.targets).toHaveLength(2001)
    // Duplicate issue ids and opaque identifiers are valid in the published schema.
    const duplicate = readObjectiveDocument({
      ...base,
      targets: [{ issueId: 1, identifier: 'MKT-1', number: 1 }],
      nodes: [...base.nodes, ...base.nodes],
      ready: [1, 1]
    })
    expect(duplicate?.nodes).toHaveLength(2)
  })

  it('requires the source and preview time and rejects a graph deeper than 100', () => {
    const base = {
      schemaVersion: 1,
      graphVersion: 'graph',
      previewedAt: '2026-12-02T09:00:00Z',
      source: { projectKey: 'MKT', actorId: 'user-7' },
      targets: [{ issueId: 0, identifier: 'MKT-0', number: 0 }],
      layers: [],
      ready: [],
      blocked: [],
      completed: [],
      canceled: [],
      invalid: [],
      context: [],
      warnings: [],
      errors: []
    }
    expect(readObjectiveDocument({ ...base, source: undefined, nodes: [] })).toBeNull()
    expect(readObjectiveDocument({ ...base, previewedAt: undefined, nodes: [] })).toBeNull()
    const chain = Array.from({ length: 102 }, (_, issueId) => ({
      issueId,
      identifier: `MKT-${issueId}`,
      number: issueId,
      title: `Issue ${issueId}`,
      projectKey: 'MKT',
      stateType: 'started',
      statusName: 'In Progress',
      role: 'target',
      readiness: 'ready',
      dependsOn: issueId === 0 ? [] : [issueId - 1]
    }))
    expect(readObjectiveDocument({ ...base, nodes: chain })).toBeNull()
  })
})
