#!/usr/bin/env node
// Runtime proof, against the installed release-please, that the first-parent range leaves one sync
// line and drops the upstream commits a sync merge carries. Fails the release job before any write.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { Manifest, setLogger } from 'release-please'
import { parseConventionalCommits } from 'release-please/build/src/commit.js'
import { DefaultVersioningStrategy } from 'release-please/build/src/versioning-strategies/default.js'
import { Version } from 'release-please/build/src/version.js'
import {
  filterKairoReleaseCommits,
  normalizeKairoReleaseCommit,
  readFirstParentCommits,
  releaseBoundaryForManifest
} from '../scripts/release/release-please/kairo-commit-filter.mjs'
import { CommitSplit } from 'release-please/build/src/util/commit-split.js'
import { filteredScm } from './run.mjs'
import { withFreshReleaseBody } from '../scripts/release/release-please/release-pr-freshness.mjs'
import { extractReleaseSnapshots } from '../scripts/release/versioning/release-snapshot.mjs'
import {
  findReleaseCommit,
  verifyReleaseCommit
} from '../scripts/release/versioning/create-release-tag.mjs'

const silentLogger = { error() {}, warn() {}, info() {}, debug() {}, trace() {} }
setLogger(silentLogger)

const configFile = 'config/release-please/release-please-config.json'
const manifestFile = 'config/release-please/.release-please-manifest.json'
const config = JSON.parse(readFileSync(configFile, 'utf8'))
const versions = JSON.parse(readFileSync(manifestFile, 'utf8'))
const manifestVersion = versions['.']
const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version
assert.match(manifestVersion, /^\d+\.\d+\.\d+$/, 'the manifest carries a version')
assert.equal(
  packageVersion,
  manifestVersion,
  'package.json and the release manifest agree before the tagger runs'
)
// Every release cycle reads the version from the checkout, so the proof must too. The next version
// is a patch bump because a sync-only cycle contains no feature or breaking commit.
const [manifestMajor, manifestMinor, manifestPatch] = manifestVersion.split('.').map(Number)
const nextVersion = `${manifestMajor}.${manifestMinor}.${manifestPatch + 1}`
const nextMinorVersion = `${manifestMajor}.${manifestMinor + 1}.0`

const context = { owner: 'Studio-Saelix', repo: 'kairo', targetBranch: 'main' }
const pullRequest = (overrides) => ({
  baseBranchName: 'main',
  headRepositoryFullName: 'Studio-Saelix/kairo',
  labels: [],
  files: [],
  body: '',
  ...overrides
})

const syncMerge = {
  sha: 'main-sync-merge',
  message:
    'Merge pull request #71 from Studio-Saelix/sync/upstream-v1.4.287\n\n' +
    'chore(sync): sync upstream v1.4.287',
  pullRequest: pullRequest({
    number: 71,
    title: 'chore(sync): sync upstream v1.4.287',
    mergeCommitOid: 'main-sync-merge',
    headBranchName: 'sync/upstream-v1.4.287'
  }),
  files: ['src/upstream.ts']
}
const releaseTagCommit = {
  sha: 'release-tag-commit',
  message: `chore: release ${manifestVersion}`,
  pullRequest: undefined,
  files: ['package.json']
}
const squashCommit = {
  sha: 'squash-commit',
  message: 'feat(vault): add a Kairo feature (#70)',
  pullRequest: pullRequest({
    number: 70,
    title: 'feat(vault): add a Kairo feature',
    mergeCommitOid: 'squash-commit',
    headBranchName: 'feature/vault'
  }),
  files: ['src/vault.ts']
}

const kept = filterKairoReleaseCommits([syncMerge, releaseTagCommit, squashCommit], context)

assert.deepEqual(
  kept.map((commit) => commit.sha),
  ['main-sync-merge', 'release-tag-commit', 'squash-commit'],
  'first-parent Kairo commits survive normalization'
)

const parsed = parseConventionalCommits(kept, silentLogger)
assert.deepEqual(
  parsed.map((commit) => `${commit.type}:${commit.scope ?? ''}:${commit.bareMessage}`),
  [
    'chore:sync:sync upstream v1.4.287',
    `chore::release ${manifestVersion}`,
    'feat:vault:add a Kairo feature (#70)'
  ],
  'a merge commit with a conventional PR title must parse as one conventional commit'
)

const breakingMerge = normalizeKairoReleaseCommit(
  {
    sha: 'breaking-merge',
    message:
      'Merge pull request #72 from Studio-Saelix/breaking\n\nfeat: drop the old protocol\n\nBREAKING CHANGE: old clients cannot connect',
    pullRequest: pullRequest({
      number: 72,
      title: 'feat: drop the old protocol',
      mergeCommitOid: 'breaking-merge',
      headBranchName: 'feature/breaking'
    })
  },
  context
)
assert.match(breakingMerge.message, /BREAKING CHANGE: old clients cannot connect/)

const overridden = normalizeKairoReleaseCommit(
  {
    sha: 'override-merge',
    message: 'Merge pull request #73 from Studio-Saelix/override\n\nchore: ignored title',
    pullRequest: pullRequest({
      number: 73,
      title: 'chore: ignored title',
      mergeCommitOid: 'override-merge',
      headBranchName: 'feature/override',
      body: '<!-- BEGIN_COMMIT_OVERRIDE -->\nfeat: release the documented override\n<!-- END_COMMIT_OVERRIDE -->'
    })
  },
  context
)
assert.equal(overridden.message, 'feat: release the documented override')

const untrusted = normalizeKairoReleaseCommit(
  {
    sha: 'fork-merge',
    message: 'Merge pull request #74 from fork/feature\n\nchore: fork title',
    pullRequest: pullRequest({
      number: 74,
      title: 'chore: fork title',
      mergeCommitOid: 'fork-merge',
      headBranchName: 'feature/fork',
      headRepositoryFullName: 'someone/fork',
      body: '<!-- BEGIN_COMMIT_OVERRIDE -->\nfeat!: hostile override\n<!-- END_COMMIT_OVERRIDE -->'
    })
  },
  context
)
assert.match(untrusted.message, /chore: fork title/, 'a fork PR cannot override the message')

const fakeGithub = {
  repository: { owner: 'Studio-Saelix', repo: 'kairo' },
  async *pullRequestIterator(_targetBranch, status) {
    yield {
      number: 80,
      headBranchName: 'release-please--branches--main--components--kairo',
      labels: []
    }
    yield { number: 81, headBranchName: 'feature/vault', labels: [] }
    if (status === 'MERGED') {
      yield { number: 79, headBranchName: 'release-please--branches--main', labels: [] }
    }
  },
  getGitHubApi() {
    return {
      octokit: {
        pulls: {
          async get({ pull_number }) {
            if (pull_number === 80 || pull_number === 79) {
              return {
                data: {
                  number: pull_number,
                  title: `chore: release ${manifestVersion}`,
                  body: '',
                  base: { ref: 'main' },
                  head: {
                    ref: 'release-please--branches--main',
                    repo: { full_name: 'Studio-Saelix/kairo' }
                  },
                  user: { login: 'sencho-quartermaster[bot]' },
                  merge_commit_sha: null,
                  labels: []
                }
              }
            }
            throw new Error('not found')
          }
        }
      }
    }
  },
  identity() {
    return this.repository.repo
  }
}
const scm = filteredScm(fakeGithub, { appAuthor: 'sencho-quartermaster[bot]' })
assert.equal(scm.identity(), 'kairo', 'non-iterator methods keep their receiver')

const openPullRequests = []
for await (const pullRequest of scm.pullRequestIterator('main', 'OPEN')) {
  openPullRequests.push(pullRequest)
}
assert.deepEqual(
  openPullRequests.map((pullRequest) => [pullRequest.number, pullRequest.labels]),
  [
    [80, ['autorelease: pending']],
    [81, []]
  ],
  'only the exact App release branch is marked in memory'
)
for await (const pullRequest of scm.pullRequestIterator('main', 'MERGED')) {
  assert.deepEqual(pullRequest.labels, [], 'merged PRs stay unlabelled so release-please can tag')
}

const versioning = new DefaultVersioningStrategy({ bumpMinorPreMajor: true })
const syncOnly = parseConventionalCommits(
  filterKairoReleaseCommits([syncMerge, releaseTagCommit], context),
  silentLogger
)
assert.equal(
  versioning.bump(Version.parse(manifestVersion), syncOnly).toString(),
  nextVersion,
  'a sync only cycle may only patch bump for the maintenance line'
)
const featureCommit = {
  sha: 'feature-commit',
  message: 'feat(vault): add the next Kairo feature (#81)',
  pullRequest: undefined,
  files: ['src/vault.ts']
}
const featureOnly = parseConventionalCommits(
  filterKairoReleaseCommits([featureCommit], context),
  silentLogger
)
assert.equal(
  versioning.bump(Version.parse(manifestVersion), featureOnly).toString(),
  nextMinorVersion,
  'a feature bumps the minor version before 1.0, so the next release can be 0.3.0'
)
assert.equal(config.packages['.']['changelog-path'], 'docs/releases/CHANGELOG.md')
const configOnlyGithub = {
  repository: { owner: 'Studio-Saelix', repo: 'kairo', defaultBranch: 'main' },
  async getFileJson(path) {
    if (path === configFile) {
      return config
    }
    if (path === manifestFile) {
      return versions
    }
    throw new Error(`unexpected file ${path}`)
  },
  async getFileContents(path) {
    throw new Error(`unexpected file ${path}`)
  },
  async *releaseIterator() {},
  async *tagIterator() {},
  async *mergeCommitIterator() {},
  async *pullRequestIterator() {}
}
const parsedManifest = await Manifest.fromManifest(
  configOnlyGithub,
  'main',
  configFile,
  manifestFile,
  { skipLabeling: true }
)
assert.equal(parsedManifest.releasedVersions['.'].toString(), manifestVersion)
assert.equal(parsedManifest.repositoryConfig['.'].bumpMinorPreMajor, true)
assert.equal(parsedManifest.repositoryConfig['.'].includeComponentInTag, false)

const simulatedPullRequests = []
const simulationGithub = {
  repository: { owner: 'Studio-Saelix', repo: 'kairo', defaultBranch: 'main' },
  async getFileJson(path) {
    if (path === configFile) {
      return config
    }
    if (path === manifestFile) {
      return versions
    }
    throw new Error(`unexpected file ${path}`)
  },
  async getFileContents(path) {
    return this.getFileContentsOnBranch(path, 'main')
  },
  async getFileContentsOnBranch(path) {
    if (path === 'package.json') {
      return {
        content: Buffer.from(JSON.stringify({ name: 'kairo', version: manifestVersion })).toString(
          'base64'
        )
      }
    }
    throw new Error(`unexpected file ${path}`)
  },
  async *releaseIterator() {
    yield {
      name: `v${manifestVersion}`,
      tagName: `v${manifestVersion}`,
      sha: releaseTagCommit.sha,
      draft: false,
      url: 'https://example.test'
    }
  },
  async *tagIterator() {
    yield { name: `v${manifestVersion}`, sha: releaseTagCommit.sha }
  },
  async *mergeCommitIterator() {
    for (const commit of filterKairoReleaseCommits([syncMerge, releaseTagCommit], context)) {
      yield commit
    }
  },
  async *pullRequestIterator() {},
  async createPullRequest(pullRequest, targetBranch, message, updates) {
    simulatedPullRequests.push({ pullRequest, targetBranch, message, updates })
    return {
      number: 90,
      headBranchName: pullRequest.headBranchName,
      baseBranchName: targetBranch,
      title: pullRequest.title,
      body: pullRequest.body,
      labels: pullRequest.labels,
      files: []
    }
  },
  async updatePullRequest() {
    throw new Error('unexpected pull request update')
  },
  async commentOnIssue() {},
  async removeIssueLabels() {},
  async addIssueLabels() {}
}
const simulationManifest = await Manifest.fromManifest(
  simulationGithub,
  'main',
  configFile,
  manifestFile,
  {
    skipLabeling: true,
    labels: ['autorelease: pending'],
    logger: { error() {}, warn() {}, info() {}, debug() {}, trace() {} }
  }
)
await simulationManifest.createPullRequests()
assert.equal(simulatedPullRequests.length, 1, 'one release pull request for the sync')
assert.equal(simulatedPullRequests[0].pullRequest.title, `chore: release ${nextVersion}`)
assert.match(
  simulatedPullRequests[0].pullRequest.body,
  /## Performance\n\nNone, because a release pull request/,
  'the release pull request body carries the configured Performance footer'
)
assert.match(
  simulatedPullRequests[0].pullRequest.headBranchName,
  /^release-please--branches--main/,
  'the synthetic open-PR label matches the release branch release-please creates'
)
const changelogUpdate = simulatedPullRequests[0].updates.find(
  (update) => update.path === 'docs/releases/CHANGELOG.md'
)
assert.ok(changelogUpdate, 'the changelog lives under an existing directory')
const changelogContent = changelogUpdate.updater.updateContent('')
assert.ok(
  changelogContent.includes(`## [${nextVersion}]`),
  'the changelog records the next version'
)
assert.match(changelogContent, /sync upstream v1\.4\.287/)
assert.doesNotMatch(changelogContent, /upstream feature/)

// Existing open release PRs must be updated with a fresh body, not silently reused. This is the
// path the first live release PR took, and it previously kept the old default footer and markers.
const existingUpdates = []
const existingPrBody = [
  ':robot: I have created a release *beep* *boop*',
  '---',
  '',
  `## [${nextVersion}](https://example.test) (2026-12-02)`,
  '',
  '### Features',
  '',
  '* sync upstream v1.4.287',
  '',
  '---',
  'This PR was generated with [Release Please](https://github.com/googleapis/release-please).',
  '',
  `<!-- kairo-release-snapshot: ${'a'.repeat(40)} -->`,
  '',
  `<!-- kairo-release-snapshot: ${'b'.repeat(40)} -->`
].join('\n')
const existingGithub = {
  ...simulationGithub,
  async *pullRequestIterator(_targetBranch, status) {
    if (status === 'OPEN') {
      yield {
        number: 75,
        headBranchName: 'release-please--branches--main--components--kairo',
        baseBranchName: 'main',
        title: `chore: release ${nextVersion}`,
        body: existingPrBody,
        labels: ['autorelease: pending'],
        files: []
      }
    }
  },
  async createPullRequest() {
    throw new Error('existing release pull request should be updated, not created')
  },
  async updatePullRequest(number, releasePullRequest, targetBranch) {
    const body = releasePullRequest.body.toString()
    existingUpdates.push({ number, title: releasePullRequest.title, body })
    return {
      number,
      headBranchName: 'release-please--branches--main--components--kairo',
      baseBranchName: targetBranch,
      title: releasePullRequest.title.toString(),
      body,
      labels: [],
      files: []
    }
  }
}
const existingManifest = await Manifest.fromManifest(
  existingGithub,
  'main',
  configFile,
  manifestFile,
  {
    skipLabeling: true,
    labels: ['autorelease: pending'],
    logger: { error() {}, warn() {}, info() {}, debug() {}, trace() {} }
  }
)
await existingManifest.createPullRequests()
assert.equal(existingUpdates.length, 1, 'an existing open release PR is updated')
assert.match(
  existingUpdates[0].body,
  /## Performance\n\nNone, because a release pull request/,
  'the existing release PR update carries the configured Performance footer'
)
assert.equal(
  extractReleaseSnapshots(existingUpdates[0].body).length,
  0,
  'release-please body has no stale markers'
)
const repairedBody = withFreshReleaseBody(
  existingUpdates[0].body,
  'c'.repeat(40),
  config['pull-request-footer']
)
assert.deepEqual(
  extractReleaseSnapshots(repairedBody),
  ['c'.repeat(40)],
  'the wrapper leaves exactly one current snapshot marker'
)

// Real-history proof for the #58 sync merge: the first-parent range contributes the merge alone,
// while the reachable history adds 588 upstream commits through its second parent.
function gitCount(...args) {
  return Number(execFileSync('git', args, { encoding: 'utf8' }).trim())
}
try {
  execFileSync('git', ['cat-file', '-e', 'c871c648da88775fa9ffeb56c11b01f63032081e^{commit}'], {
    stdio: 'ignore'
  })
  assert.equal(
    gitCount(
      'rev-list',
      '--first-parent',
      '--count',
      '6f813beef8987400f980111b02f44436b9b862a1..c871c648da88775fa9ffeb56c11b01f63032081e'
    ),
    1
  )
  assert.equal(
    gitCount(
      'rev-list',
      '--count',
      '6f813beef8987400f980111b02f44436b9b862a1..c871c648da88775fa9ffeb56c11b01f63032081e'
    ),
    588
  )
  execFileSync('git', ['cat-file', '-e', 'af764a697f4^{commit}'], { stdio: 'ignore' })
  assert.throws(() =>
    execFileSync(
      'git',
      ['merge-base', '--is-ancestor', 'af764a697f4', '6f813beef8987400f980111b02f44436b9b862a1'],
      {
        stdio: 'ignore'
      }
    )
  )
} catch (error) {
  if (error.status !== 128) {
    throw error
  }
}

// Real-history proof for the 0.2.0 release: the tagger must pick the merged release pull request
// 8f8ddae, not HEAD, for as long as that release commit stays on first-parent main.
const RELEASE_0_2_0_COMMIT = '8f8ddae4e37774de3f6752ea2e99f0008ec1d841'
try {
  execFileSync('git', ['cat-file', '-e', `${RELEASE_0_2_0_COMMIT}^{commit}`], { stdio: 'ignore' })
  execFileSync('git', ['rev-parse', '--verify', 'refs/tags/v0.1.0'], { stdio: 'ignore' })
  const found = findReleaseCommit({ version: '0.2.0', cwd: process.cwd() })
  assert.equal(found.commit, RELEASE_0_2_0_COMMIT, 'the tagger finds 0.2.0 at its release merge')
  assert.equal(found.previous, 'v0.1.0')
  verifyReleaseCommit({
    releaseCommit: found.commit,
    version: '0.2.0',
    cwd: process.cwd()
  })
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const ahead = Number(
    execFileSync('git', ['rev-list', '--count', `${RELEASE_0_2_0_COMMIT}..HEAD`], {
      encoding: 'utf8'
    }).trim()
  )
  if (head !== RELEASE_0_2_0_COMMIT) {
    assert.ok(ahead > 0, 'newer commits sit above the 0.2.0 release commit')
  }
  console.log('[release-please] real-history 0.2.0 tag proof passed')
} catch (error) {
  if (error.status !== 128) {
    throw error
  }
  console.log('[release-please] real-history 0.2.0 tag proof skipped outside full history')
}

// Real-history proof against the pinned release-please CommitSplit. Synthetic commits above already
// carried files, which is why the first live run failed outside this self-test.
try {
  const boundary = releaseBoundaryForManifest({ manifestPath: manifestFile })
  const realCommits = readFirstParentCommits(process.cwd(), boundary)
  for (const commit of realCommits) {
    assert.ok(Array.isArray(commit.files), `real commit ${commit.sha} has no files`)
  }
  new CommitSplit({ includeEmpty: true, packagePaths: ['.'] }).split(realCommits)
  console.log(
    `[release-please] real first-parent commits since ${boundary.tag} pass CommitSplit (${realCommits.length})`
  )
} catch (error) {
  if (
    !/not on the first-parent line|no annotated Kairo tag|has no root package version/.test(
      error.message
    )
  ) {
    throw error
  }
  console.log('[release-please] real-history CommitSplit proof skipped outside main history')
}

console.log('[release-please] Kairo commit filter self-test passed')
