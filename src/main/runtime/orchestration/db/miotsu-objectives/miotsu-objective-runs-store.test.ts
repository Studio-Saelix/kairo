import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

async function databasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-'))
  directories.push(directory)
  return join(directory, 'orchestration.db')
}

function adoptInput(revision: number) {
  return {
    installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    objectiveId: 'obj-01J0EXAMPLE',
    revision,
    apiOrigin: 'https://miotsu.example.test',
    account: 'work',
    graphVersion: 'graph-1',
    principalId: 'user-7',
    objectiveVersion: 4,
    objectiveStatus: 'available' as const,
    executionRef: `kairo-ref-${revision}`,
    claimKey: `claim-key-${revision}`,
    branch: 'feat/objective-endpoint',
    repository: 'acme/miotsu',
    baseBranch: 'main',
    executionTarget: 'interactive' as const,
    desiredOutcome: 'Ship the objective endpoint.',
    credentialFingerprint: 'fingerprint-1'
  }
}

describe('Miotsu objective Run association', () => {
  it('maps one objective revision to exactly one Run across restarts', async () => {
    const path = await databasePath()
    const first = new OrchestrationDb(path)
    const adopted = first.adoptMiotsuObjectiveRun(adoptInput(3))
    const again = first.adoptMiotsuObjectiveRun(adoptInput(3))
    expect(again.runId).toBe(adopted.runId)
    expect(again.executionRef).toBe(adopted.executionRef)
    expect(first.runs.getRun(adopted.runId)?.objective).toBe('Ship the objective endpoint.')
    first.close()

    const reopened = new OrchestrationDb(path)
    const recovered = reopened.adoptMiotsuObjectiveRun(adoptInput(3))
    expect(recovered.runId).toBe(adopted.runId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The test reads a SQLite count row from a fixed query.
    const runs = reopened.db
      .prepare('SELECT COUNT(*) AS count FROM runs WHERE legacy = 0')
      .get() as { count: number }
    expect(runs.count).toBe(1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The test reads a SQLite count row from a fixed query.
    const associations = reopened.db
      .prepare('SELECT COUNT(*) AS count FROM miotsu_objective_runs')
      .get() as { count: number }
    expect(associations.count).toBe(1)
    reopened.close()
  })

  it('creates a new Run for a new revision and keeps the retired one addressable', async () => {
    const path = await databasePath()
    const db = new OrchestrationDb(path)
    const revisionThree = db.adoptMiotsuObjectiveRun(adoptInput(3))
    const revisionFour = db.adoptMiotsuObjectiveRun(adoptInput(4))
    expect(revisionFour.runId).not.toBe(revisionThree.runId)
    expect(
      db.getMiotsuObjectiveRun({
        installationId: revisionThree.installationId,
        apiOrigin: revisionThree.apiOrigin,
        account: revisionThree.account,
        objectiveId: 'obj-01J0EXAMPLE',
        revision: 3
      })?.runId
    ).toBe(revisionThree.runId)
    expect(
      db.getLatestMiotsuObjectiveRun(
        revisionThree.installationId,
        revisionThree.apiOrigin,
        revisionThree.account,
        'obj-01J0EXAMPLE'
      )?.revision
    ).toBe(4)
    db.close()
  })

  it('keys the same objective revision apart by API origin and account', async () => {
    const path = await databasePath()
    const db = new OrchestrationDb(path)
    const work = db.adoptMiotsuObjectiveRun(adoptInput(3))
    const personal = db.adoptMiotsuObjectiveRun({
      ...adoptInput(3),
      apiOrigin: 'https://miotsu-personal.example.test',
      account: 'personal',
      executionRef: 'kairo-ref-personal-3',
      claimKey: 'claim-key-personal-3'
    })
    expect(personal.runId).not.toBe(work.runId)
    expect(
      db.getLatestMiotsuObjectiveRun(
        work.installationId,
        work.apiOrigin,
        work.account,
        'obj-01J0EXAMPLE'
      )?.runId
    ).toBe(work.runId)
    expect(
      db.getLatestMiotsuObjectiveRun(
        personal.installationId,
        personal.apiOrigin,
        personal.account,
        'obj-01J0EXAMPLE'
      )?.runId
    ).toBe(personal.runId)
    db.close()
  })
})
