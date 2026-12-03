import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  cachedRolloutConfig,
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  parseRolloutConfig,
  recordRolloutPayload,
  resetRolloutConfigForTests,
  resolveRolloutFlag,
  type RolloutFeedMeta
} from './rollout-flags'

const userData = { dir: '/nonexistent' }
const disk = vi.hoisted(() => {
  const state: { stall: Promise<void> | null; writes: number } = { stall: null, writes: 0 }
  return state
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      disk.writes++
      await disk.stall
      return actual.writeFile(...args)
    }
  }
})
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => userData.dir
}))

const EXPIRES_AT = '2099-12-31T00:00:00Z'
const ISSUED_AT = Date.parse('2026-12-01T00:00:00Z')
let sequence = 0
const meta = (at = ISSUED_AT + sequence * 1000): RolloutFeedMeta => {
  const digest = `digest-${sequence}`
  sequence += 1
  return { issuedAt: new Date(at).toISOString(), expiresAt: EXPIRES_AT, digest }
}

const flags = (entry: unknown) =>
  parseRolloutConfig({ rollout: { version: 1, flags: { 'mac-menu-bar-helper': entry } } })

const savedConfig = (): unknown =>
  JSON.parse(readFileSync(join(userData.dir, 'rollout-flags.json'), 'utf8')).override.config

describe('mac-menu-bar-helper rollout', () => {
  it('bakes the helper on for stable and prerelease builds and lets the kill switch win', () => {
    const resolve = (config: ReturnType<typeof flags>, appVersion: string) =>
      resolveRolloutFlag('mac-menu-bar-helper', { config, appVersion, installId: 'install' })
    expect(resolve(null, '1.4.290')).toBe(true)
    expect(resolve(null, '1.4.290-rc.3')).toBe(true)
    expect(resolve(flags({ state: 'off' }), '1.4.290')).toBe(false)
    expect(resolve(flags({ state: 'off' }), '1.4.290-rc.3')).toBe(false)
    expect(resolve(flags({ state: 'on', maxVersion: '1.4.289' }), '1.4.290')).toBe(true)
    expect(resolve(flags({ state: 'on' }), '1.4.290')).toBe(true)
    expect(resolve(flags({ state: 'on', percent: 'all' }), '1.4.290')).toBe(true)
  })
})

it('keeps compressed tool-output writes on for stable builds until the kill switch', () => {
  const resolve = (entry: unknown) =>
    resolveRolloutFlag('journal-stored-output-writes', {
      config: parseRolloutConfig({
        rollout: { version: 1, flags: entry ? { 'journal-stored-output-writes': entry } : {} }
      }),
      appVersion: '1.4.290',
      installId: null
    })
  expect(resolve(undefined)).toBe(true)
  expect(resolve({ state: 'on', percent: 0 })).toBe(true)
  expect(resolve({ state: 'off', maxVersion: '1.4.289' })).toBe(true)
  expect(resolve({ state: 'off' })).toBe(false)
})

it('keeps a saved kill switch when the next entry is unreadable, and drops it only when removed', () => {
  const off = flags({ state: 'off' })
  const payload = (entry: unknown) => ({
    rollout: { version: 1, flags: entry === undefined ? {} : { 'mac-menu-bar-helper': entry } }
  })
  expect(parseRolloutConfig(payload({ state: 'off', percent: '0' }), off)).toEqual(off)
  expect(parseRolloutConfig(payload(undefined), off)).toEqual({})
  expect(parseRolloutConfig({ id: 'campaign' }, off)).toBeNull()
})

it('saves the newest of two overlapping payloads, so a kill switch is not lost', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state } } }
  })
  try {
    const throwing = {
      get rollout(): never {
        throw new Error('unreadable payload')
      }
    }
    // A save that throws must not stop the ones after it.
    await recordRolloutPayload(throwing, meta())
    await recordRolloutPayload(payload('off'), meta())
    // The newer 'off' matches the saved text while the older 'on' is still being written.
    await Promise.all([
      recordRolloutPayload(payload('on'), meta()),
      recordRolloutPayload(payload('off'), meta())
    ])
    expect(savedConfig()).toEqual({ 'mac-menu-bar-helper': { state: 'off' } })
  } finally {
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('keeps a received kill switch when its save failed and the next entry is unreadable', async () => {
  // '/nonexistent' fails every save.
  resetRolloutConfigForTests()
  const payload = (entry: unknown) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': entry } }
  })
  await recordRolloutPayload(payload({ state: 'off' }), meta())
  await recordRolloutPayload(payload({ state: 'off', percent: 'invalid' }), meta())
  expect(latestRolloutConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
  resetRolloutConfigForTests()
})

it('keeps one write in flight and only the newest pending value while the disk stalls', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string, percent?: number) => ({
    rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state, percent } } }
  })
  let release = (): void => {}
  disk.stall = new Promise((resolve) => (release = resolve))
  disk.writes = 0
  try {
    const first = recordRolloutPayload(payload('on', 1), meta())
    await vi.waitFor(() => expect(disk.writes).toBe(1))
    const saves = Array.from({ length: 1000 }, (_, i) =>
      recordRolloutPayload(payload('on', i % 100), meta())
    )
    // An unreadable entry keeps the newest pending one rather than the stalled write's.
    saves.push(recordRolloutPayload(payload('off'), meta()))
    saves.push(recordRolloutPayload(payload('bogus'), meta()))
    expect(disk.writes).toBe(1)
    release()
    await Promise.all([first, ...saves])
    expect(disk.writes).toBe(2)
    expect(savedConfig()).toEqual({ 'mac-menu-bar-helper': { state: 'off' } })
  } finally {
    disk.stall = null
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('applies a block received during a stalled save at once, without waiting for that save', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state } } }
  })
  const received: unknown[] = []
  const stop = onRolloutConfigReceived((config) => received.push(config))
  let release = (): void => {}
  disk.stall = new Promise((resolve) => (release = resolve))
  disk.writes = 0
  try {
    const first = recordRolloutPayload(payload('on'), meta())
    await vi.waitFor(() => expect(disk.writes).toBe(1))
    const second = recordRolloutPayload(payload('off'), meta())
    // The first save is still stalled; the kill switch is already in force.
    await vi.waitFor(() =>
      expect(latestRolloutConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
    )
    await vi.waitFor(() =>
      expect(received.at(-1)).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
    )
    release()
    await Promise.all([first, second])
    expect(savedConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
  } finally {
    stop()
    disk.stall = null
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('leaves every listener on the newest block, even when one records a block or throws', async () => {
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state } } }
  })
  const last: Record<string, unknown> = {}
  const stops = [
    onRolloutConfigReceived(() => {
      throw new Error('listener failed')
    }),
    onRolloutConfigReceived((config) => {
      last.a = config
      if (config['journal-stored-output-writes']?.state === 'on') {
        void recordRolloutPayload(payload('off'), meta())
      }
    }),
    onRolloutConfigReceived((config) => (last.b = config))
  ]
  try {
    await recordRolloutPayload(payload('on'), meta())
    await vi.waitFor(() =>
      expect(last).toEqual({
        a: { 'journal-stored-output-writes': { state: 'off' } },
        b: { 'journal-stored-output-writes': { state: 'off' } }
      })
    )
    expect(latestRolloutConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
  } finally {
    for (const stop of stops) {
      stop()
    }
    resetRolloutConfigForTests()
  }
})

it('delivers blocks recorded together once, as the newest', async () => {
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state } } }
  })
  const seen: unknown[] = []
  const stop = onRolloutConfigReceived((config) => seen.push(config))
  try {
    await recordRolloutPayload(payload('on'), meta())
    seen.length = 0
    const both = [
      recordRolloutPayload(payload('off'), meta()),
      recordRolloutPayload(payload('on'), meta())
    ]
    await Promise.all(both)
    expect(seen).toEqual([{ 'journal-stored-output-writes': { state: 'on' } }])
  } finally {
    stop()
    resetRolloutConfigForTests()
  }
})

it('refuses a payload older than the newest one seen', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state } } }
  })
  const newer = { issuedAt: '2026-12-02T00:00:00Z', expiresAt: EXPIRES_AT, digest: 'newer' }
  const older = { issuedAt: '2026-12-01T00:00:00Z', expiresAt: EXPIRES_AT, digest: 'older' }
  try {
    await recordRolloutPayload(payload('off'), newer)
    await recordRolloutPayload(payload('on'), older)
    expect(latestRolloutConfig()).toEqual({ 'mac-menu-bar-helper': { state: 'off' } })
    expect(savedConfig()).toEqual({ 'mac-menu-bar-helper': { state: 'off' } })
  } finally {
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('drops a live override at its expiry and notifies running consumers', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-12-02T00:00:00Z'))
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = {
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state: 'off' } } }
  }
  const seen: unknown[] = []
  const stop = onRolloutConfigReceived((config) => seen.push(config))
  try {
    expect(
      await recordRolloutPayload(payload, {
        issuedAt: '2026-12-02T00:00:00Z',
        expiresAt: '2026-12-02T00:00:01Z',
        digest: 'live'
      })
    ).toBe(true)
    expect(latestRolloutConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
    vi.advanceTimersByTime(2000)
    expect(latestRolloutConfig()).toEqual({})
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({}))
  } finally {
    stop()
    vi.useRealTimers()
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('refuses equal issuance with different bytes and future issuance beyond skew', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state } } }
  })
  const metadata = { issuedAt: '2026-12-02T00:00:00Z', expiresAt: EXPIRES_AT, digest: 'same' }
  try {
    expect(await recordRolloutPayload(payload('off'), metadata)).toBe(true)
    expect(await recordRolloutPayload(payload('on'), { ...metadata, digest: 'other' })).toBe(false)
    expect(latestRolloutConfig()).toEqual({ 'mac-menu-bar-helper': { state: 'off' } })
    const future = new Date(Date.now() + 10 * 60_000).toISOString()
    expect(
      await recordRolloutPayload(payload('on'), {
        issuedAt: future,
        expiresAt: EXPIRES_AT,
        digest: 'future'
      })
    ).toBe(false)
  } finally {
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('ignores an expired payload and drops an expired cached override', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state } } }
  })
  try {
    await recordRolloutPayload(payload('off'), {
      issuedAt: '2020-01-01T00:00:00Z',
      expiresAt: '2021-01-01T00:00:00Z',
      digest: 'expired'
    })
    expect(latestRolloutConfig()).toBeNull()

    writeFileSync(
      join(userData.dir, 'rollout-flags.json'),
      JSON.stringify({
        issuedAt: '2020-01-01T00:00:00Z',
        expiresAt: '2021-01-01T00:00:00Z',
        config: { 'mac-menu-bar-helper': { state: 'off' } }
      })
    )
    resetRolloutConfigForTests()
    await loadCachedRolloutConfig()
    expect(cachedRolloutConfig()).toBeNull()
  } finally {
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})
