import { beforeEach, expect, it, vi } from 'vitest'
import { runPullAction, type ConsolePullDeps, type PullAction } from './console-pull-actions'
import type { ConsolePullWork } from './console-pull-work'

const URL_812 = 'https://github.com/Studio/app/pull/812'
const HEAD = 'a'.repeat(40)
const SLUG = { owner: 'Studio', repo: 'app', host: 'github.com' }
const PULL = { workId: 'item:1', url: URL_812 }
const work: ConsolePullWork = {
  pullRequests: [URL_812],
  issue: null,
  worktreeId: 'repo-1::/work/tree'
}
type Item = Exclude<
  NonNullable<Awaited<ReturnType<ConsolePullDeps['runtime']['getRepoWorkItemByOwnerRepo']>>>,
  'refused'
>
const open: Item = {
  id: '1',
  type: 'pr',
  number: 812,
  title: 'Sign in with a passkey',
  state: 'open',
  url: URL_812,
  labels: [],
  updatedAt: '',
  author: 'ada',
  branchName: 'ada/passkeys',
  baseRefName: 'main',
  headSha: HEAD,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED',
  reviewRequests: [{ login: 'ben', name: null, avatarUrl: '' }],
  mergeMethodSettings: {
    defaultMethod: 'squash',
    allowedMethods: { merge: true, squash: true, rebase: false }
  }
}

let item: Item | null
const ok = async () => ({ ok: true as const })
const runtime = {
  getRepoWorkItemByOwnerRepo: vi.fn(async () => item),
  getRepoPRChecks: vi.fn<ConsolePullDeps['runtime']['getRepoPRChecks']>(async () => [
    { name: 'build', status: 'completed', conclusion: 'success', url: null },
    { name: 'lint', status: 'completed', conclusion: 'failure', url: null },
    { name: 'docs', status: 'completed', conclusion: 'skipped', url: null },
    { name: 'e2e', status: 'in_progress', conclusion: null, url: null }
  ]),
  listRepoAssignableUsers: vi.fn(async () =>
    ['ada', 'ben', 'cleo'].map((login) => ({ login, name: null, avatarUrl: '' }))
  ),
  addRepoIssueComment: vi.fn<ConsolePullDeps['runtime']['addRepoIssueComment']>(async () => ({
    ok: false,
    error: 'Locked'
  })),
  markRepoPRReadyForReview: vi.fn(ok),
  requestRepoPRReviewers: vi.fn(ok),
  rerunRepoPRChecks: vi.fn(async () => ({ ok: true as const, count: 1 })),
  mergeRepoPR: vi.fn<ConsolePullDeps['runtime']['mergeRepoPR']>(ok)
}
const acted = vi.fn()
const identity = { canonicalKey: 'github.com/studio/app', remoteName: 'origin', remoteUrl: '' }

const run = (action: PullAction, on = work) =>
  runPullAction(
    { runtime, acted, repos: () => [{ id: 'other', gitRemoteIdentity: identity }] },
    on,
    action
  )

beforeEach(() => {
  vi.clearAllMocks()
  item = open
})

it('shows what stands between it and a merge, with the repository’s usual way first', async () => {
  expect(await run({ do: 'pull.open', ...PULL })).toEqual({
    ok: true,
    answer: {
      pull: {
        state: 'open',
        title: 'Sign in with a passkey',
        branch: 'ada/passkeys',
        base: 'main',
        commit: HEAD,
        checks: { passed: 1, running: 1, failed: ['lint'] },
        review: 'approved',
        conflicts: false,
        asked: ['ben'],
        people: ['cleo'],
        ways: ['squash', 'merge']
      }
    }
  })
})

it('offers no way to merge what GitHub would refuse, and says why', async () => {
  const stopped = async (change: Partial<Item>) => {
    item = { ...open, ...change }
    const { answer } = await run({ do: 'pull.open', ...PULL })
    return [answer?.pull?.stop, answer?.pull?.ways.length]
  }
  expect(await stopped({ state: 'draft' })).toEqual(['draft', 0])
  expect(await stopped({ mergeable: 'CONFLICTING' })).toEqual(['conflicts', 0])
  expect(await stopped({ reviewDecision: 'REVIEW_REQUIRED' })).toEqual(['review', 0])
  expect(await stopped({ mergeStateStatus: 'BLOCKED' })).toEqual(['rules', 0])
  expect(await stopped({ mergeQueueRequired: true })).toEqual(['queue', 0])
  expect(await stopped({ viewerCanMerge: false })).toEqual(['no_access', 0])
  expect(await stopped({ state: 'merged' })).toEqual([undefined, 0])
})

it('merges the commit that was looked at, and refuses once there is a newer one', async () => {
  const merge = { do: 'pull.merge', ...PULL, way: 'squash', commit: HEAD } as const
  expect(await run(merge)).toEqual({ ok: true })
  expect(runtime.mergeRepoPR).toHaveBeenCalledWith('id:repo-1', 812, 'squash', SLUG, HEAD)
  expect(acted).toHaveBeenCalledWith('id:repo-1', 'ada/passkeys', 812)

  runtime.mergeRepoPR.mockClear()
  const newer = 'b'.repeat(40)
  item = { ...open, headSha: newer }
  expect(await run(merge)).toMatchObject({
    ok: false,
    reason: 'changed',
    answer: { pull: { commit: newer } }
  })
  expect(runtime.mergeRepoPR).not.toHaveBeenCalled()
})

it('passes on GitHub’s own reason, and reads nothing again after a refusal', async () => {
  runtime.mergeRepoPR.mockResolvedValueOnce({ ok: false, error: 'Merging is blocked.' })
  expect(await run({ do: 'pull.merge', ...PULL, way: 'merge', commit: HEAD })).toEqual({
    ok: false,
    reason: 'invalid',
    answer: { message: 'Merging is blocked.' }
  })
  expect(await run({ do: 'pull.comment', ...PULL, text: 'Nice' })).toMatchObject({
    ok: false,
    answer: { message: 'Locked' }
  })
  expect(acted).not.toHaveBeenCalled()
})

it('marks ready, asks for reviews and reruns only what failed', async () => {
  await run({ do: 'pull.ready', ...PULL })
  expect(runtime.markRepoPRReadyForReview).toHaveBeenCalledWith('id:repo-1', 812, SLUG)
  await run({ do: 'pull.review', ...PULL, people: ['cleo'] })
  expect(runtime.requestRepoPRReviewers).toHaveBeenCalledWith('id:repo-1', 812, ['cleo'], SLUG)
  await run({ do: 'pull.rerun', ...PULL, commit: HEAD })
  expect(runtime.rerunRepoPRChecks).toHaveBeenCalledWith('id:repo-1', 812, {
    headSha: HEAD,
    failedOnly: true,
    prRepo: SLUG
  })
})

it('touches only a pull request of that work, through a copy of its repository here', async () => {
  const url = 'https://github.com/studio/app/pull/900'
  expect(await run({ do: 'pull.ready', workId: 'item:1', url })).toEqual({
    ok: false,
    reason: 'not_found'
  })
  expect(runtime.getRepoWorkItemByOwnerRepo).not.toHaveBeenCalled()

  await run({ do: 'pull.ready', ...PULL }, { ...work, worktreeId: null })
  expect(runtime.markRepoPRReadyForReview).toHaveBeenCalledWith('id:other', 812, SLUG)
  const elsewhere = 'https://github.com/someone/else/pull/1'
  expect(
    await run(
      { do: 'pull.ready', workId: 'item:1', url: elsewhere },
      { ...work, worktreeId: null, pullRequests: [elsewhere] }
    )
  ).toMatchObject({ ok: false, reason: 'invalid' })
})
