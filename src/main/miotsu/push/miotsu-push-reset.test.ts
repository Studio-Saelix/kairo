import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MiotsuPushReceivedObjective } from '../../../shared/miotsu/miotsu-push-types'
import { MiotsuPushStore } from './miotsu-push-store'
import { runMiotsuPushReset } from './miotsu-push-reset'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('Miotsu reset reconciliation', () => {
  it('keeps the target recorded by the reset list', async () => {
    const { store, key } = await harness()
    const outcome = await runMiotsuPushReset(
      {
        store,
        connectionKey: key,
        deliveryId: 'kairo-test',
        listReset: async () => ({
          ok: true,
          page: {
            objectives: [
              {
                objectiveId: 'obj-listed',
                revision: 2,
                status: 'available',
                graphVersion: 'g-2',
                repository: null,
                target: 'bot:b_ec'
              }
            ],
            nextCursor: null
          }
        }),
        readReset: async () => ({ ok: false, error: { code: 'not_visible', message: 'missing' } }),
        now: () => 1796374800000
      },
      604800
    )

    expect(outcome).toEqual({ ok: true, inconsistent: false })
    expect(await store.received(key, 'obj-listed')).toMatchObject({
      target: 'bot:b_ec',
      source: 'reset'
    })
  })

  it('does not reconcile a partial page set or drop an absent terminal objective', async () => {
    const { store, key } = await harness()
    await store.putReceived(key, terminalRecord())

    const outcome = await runMiotsuPushReset(
      {
        store,
        connectionKey: key,
        deliveryId: 'kairo-test',
        listReset: async () => ({
          ok: true,
          page: {
            objectives: [
              {
                objectiveId: 'obj-listed',
                revision: 1,
                status: 'available',
                graphVersion: 'g-1',
                repository: null,
                target: null
              }
            ],
            nextCursor: 'page-2'
          }
        }),
        readReset: async () => ({ ok: false, error: { code: 'not_visible', message: 'missing' } }),
        now: () => 1796374800000
      },
      604800
    )

    expect(outcome).toEqual({ ok: false, inconsistent: false })
    expect(await store.received(key, 'obj-terminal-old')).not.toBeNull()
    expect(await store.received(key, 'obj-listed')).toBeNull()
  })

  it('retries once and reports the list as failed, so the cursor cannot advance', async () => {
    const { store, key } = await harness()
    const listReset = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'transport' as const, message: 'down' }
    }))

    const outcome = await runMiotsuPushReset(
      {
        store,
        connectionKey: key,
        deliveryId: 'kairo-test',
        listReset,
        readReset: async () => ({ ok: false, error: { code: 'not_visible', message: 'missing' } }),
        now: () => 1796374800000
      },
      604800
    )

    expect(outcome).toEqual({ ok: false, inconsistent: false })
    expect(listReset).toHaveBeenCalledTimes(2)
  })
})

async function harness() {
  const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-push-reset-'))
  directories.push(directory)
  const key = 'inst\u0000https://miotsu.example.test\u0000work'
  return { store: new MiotsuPushStore({ baseDirectory: directory }), key }
}

function terminalRecord(): MiotsuPushReceivedObjective {
  return {
    objectiveId: 'obj-terminal-old',
    revision: 1,
    status: 'completed',
    graphVersion: 'g-1',
    target: null,
    repository: 'acme/miotsu',
    baseBranch: 'main',
    issueRefs: [44],
    source: 'stream',
    receivedAt: '2026-12-04T09:00:00.000Z',
    cancelledAt: null
  }
}
