import { beforeEach, expect, it, vi } from 'vitest'
import type { HostedReviewCreationEligibility } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { GitStatusResult } from '../../shared/git/status/git-status-types'
import {
  runBranchAction,
  type BranchAction,
  type ConsoleBranchDeps
} from './console-branch-actions'
import type { ConsolePullWork } from './console-pull-work'

const HEAD = 'a'.repeat(40)
const work: ConsolePullWork = {
  pullRequests: [],
  issue: {
    known: { key: 'studio/app#12' },
    place: { tool: 'github', repoId: 'repo-1', number: 12, url: undefined }
  },
  worktreeId: 'repo-1::/work/tree'
}
const pushed: GitStatusResult = {
  entries: [],
  conflictOperation: 'unknown',
  head: HEAD,
  branch: 'refs/heads/ada/passkeys',
  upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
}
const canCreate: HostedReviewCreationEligibility = {
  provider: 'github',
  review: null,
  canCreate: true,
  blockedReason: null,
  nextAction: null,
  reviewLookupOutcome: 'not_found',
  defaultBaseRef: 'main',
  head: 'ada/passkeys',
  title: 'Sign in with a passkey',
  body: 'Adds passkeys.'
}

let status: GitStatusResult
let review: HostedReviewCreationEligibility
const createHostedReview = vi.fn<ConsoleBranchDeps['runtime']['createHostedReview']>()
const acted = vi.fn()

const run = (action: BranchAction, on = work) =>
  runBranchAction(
    {
      runtime: {
        getRuntimeGitStatus: async () => status,
        getRuntimeGitUpstreamStatus: async () => ({ hasUpstream: false, ahead: 0, behind: 0 }),
        getHostedReviewCreationEligibility: async () => review,
        createHostedReview
      },
      projectName: () => 'App',
      acted
    },
    on,
    action
  )
const OPEN = { do: 'branch.open', workId: 'item:1' } as const
const CREATE = {
  do: 'pull.create',
  workId: 'item:1',
  commit: HEAD,
  base: 'main',
  title: 'Passkeys',
  body: 'Text',
  draft: true
} as const

beforeEach(() => {
  status = pushed
  review = canCreate
  acted.mockReset()
  const url = 'https://github.com/studio/app/pull/9'
  createHostedReview.mockReset().mockResolvedValue({ ok: true, number: 9, url })
})

it('offers the branch the work left, with a line that links its GitHub issue', async () => {
  expect(await run(OPEN)).toEqual({
    ok: true,
    answer: {
      branch: {
        repository: 'App',
        branch: 'ada/passkeys',
        base: 'main',
        commit: HEAD,
        title: 'Sign in with a passkey',
        body: 'Adds passkeys.\n\nCloses studio/app#12'
      }
    }
  })
})

it('says what is left to do in Kairo first', async () => {
  const why = async (change: Partial<HostedReviewCreationEligibility>) => {
    review = { ...canCreate, canCreate: false, ...change }
    return (await run(OPEN)).answer?.message
  }
  expect(await why({ blockedReason: 'needs_push' })).toContain('Push them in Kairo first')
  expect(await why({ blockedReason: 'dirty' })).toContain('aren’t committed')
  expect(await why({ blockedReason: null })).toContain('Try again')
  expect(await why({ provider: 'gitlab' })).toContain('isn’t on GitHub')
  status = { ...pushed, branch: undefined }
  expect(await why({})).toContain('isn’t on a branch')
  expect(await run(OPEN, { ...work, worktreeId: null })).toMatchObject({ reason: 'invalid' })
})

it('makes it from the commit that was shown, and refuses once the branch moved on', async () => {
  expect(await run(CREATE)).toEqual({
    ok: true,
    answer: { made: { name: '#9', url: 'https://github.com/studio/app/pull/9' } }
  })
  expect(createHostedReview).toHaveBeenCalledWith({
    repoSelector: 'id:repo-1',
    worktreeSelector: 'id:repo-1::/work/tree',
    provider: 'github',
    base: 'main',
    head: 'ada/passkeys',
    title: 'Passkeys',
    body: 'Text',
    draft: true,
    useTemplate: false
  })
  expect(acted).toHaveBeenCalledWith('id:repo-1', 'ada/passkeys', 9)

  createHostedReview.mockClear()
  status = { ...pushed, head: 'b'.repeat(40) }
  expect(await run(CREATE)).toMatchObject({ ok: false, reason: 'changed' })
  expect(createHostedReview).not.toHaveBeenCalled()
})
