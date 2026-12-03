#!/usr/bin/env node
// Runtime proof, against the installed release-please, that the filter leaves one sync line and
// drops the upstream commits a sync merge carries. Fails the release job before any PR or tag write.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Manifest, setLogger } from 'release-please'
import { parseConventionalCommits } from 'release-please/build/src/commit.js'
import { DefaultVersioningStrategy } from 'release-please/build/src/versioning-strategies/default.js'
import { Version } from 'release-please/build/src/version.js'
import {
  filterKairoReleaseCommits,
  isKairoReleaseCommit
} from '../scripts/release/release-please/kairo-commit-filter.mjs'
import { filteredScm } from './run.mjs'

const silentLogger = { error() {}, warn() {}, info() {}, debug() {}, trace() {} }
setLogger(silentLogger)

const syncMerge = {
  sha: 'main-sync-merge',
  message:
    'Merge pull request #71 from Studio-Saelix/sync/upstream-v1.4.287\n\n' +
    'chore(sync): sync upstream v1.4.287',
  pullRequest: {
    number: 71,
    title: 'chore(sync): sync upstream v1.4.287',
    mergeCommitOid: 'main-sync-merge',
    body: ''
  },
  files: ['src/upstream.ts']
}
const upstreamFeature = {
  sha: 'upstream-feature',
  message: 'feat(upstream): add an upstream feature',
  files: ['src/upstream.ts']
}
const syncBranchCommit = {
  sha: 'sync-branch-resolution',
  message: 'fix(conflict): resolve a sync conflict',
  pullRequest: {
    number: 71,
    title: 'chore(sync): sync upstream v1.4.287',
    mergeCommitOid: 'main-sync-merge',
    body: ''
  }
}
const releaseTagCommit = {
  sha: 'release-tag-commit',
  message: 'chore: release 0.1.0',
  pullRequest: undefined,
  files: ['package.json']
}
const squashCommit = {
  sha: 'squash-commit',
  message: 'feat(vault): add a Kairo feature (#70)',
  pullRequest: {
    number: 70,
    title: 'feat(vault): add a Kairo feature',
    mergeCommitOid: 'squash-commit',
    body: ''
  },
  files: ['src/vault.ts']
}

const kairoTagShas = new Set([releaseTagCommit.sha])
const kept = filterKairoReleaseCommits(
  [syncMerge, upstreamFeature, syncBranchCommit, releaseTagCommit, squashCommit],
  kairoTagShas
)

assert.deepEqual(
  kept.map((commit) => commit.sha),
  ['main-sync-merge', 'release-tag-commit', 'squash-commit'],
  'upstream and sync-branch commits must not reach release-please'
)
assert.equal(isKairoReleaseCommit(upstreamFeature, kairoTagShas), false)

const parsed = parseConventionalCommits(kept, silentLogger)
assert.deepEqual(
  parsed.map((commit) => `${commit.type}:${commit.scope ?? ''}:${commit.bareMessage}`),
  [
    'chore:sync:sync upstream v1.4.287',
    'chore::release 0.1.0',
    'feat:vault:add a Kairo feature (#70)'
  ],
  'a merge commit with a conventional PR title must parse as one conventional commit'
)

const fakeGithub = {
  repository: { owner: 'Studio-Saelix', repo: 'kairo' },
  async *mergeCommitIterator() {
    yield syncMerge
    yield upstreamFeature
    yield syncBranchCommit
    yield releaseTagCommit
    yield squashCommit
  },
  async *pullRequestIterator(_targetBranch, status) {
    yield { number: 80, headBranchName: 'release-please--branches--main', labels: [] }
    yield { number: 81, headBranchName: 'feature/vault', labels: [] }
    if (status === 'MERGED') {
      yield { number: 79, headBranchName: 'release-please--branches--main', labels: [] }
    }
  },
  identity() {
    return this.repository.repo
  }
}
const scm = filteredScm(fakeGithub, kairoTagShas)
const proxied = []
for await (const commit of scm.mergeCommitIterator('main')) {
  proxied.push(commit.sha)
}
assert.deepEqual(proxied, ['main-sync-merge', 'release-tag-commit', 'squash-commit'])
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
  'the release branch is marked in memory so release-please finds it without writing labels'
)
for await (const pullRequest of scm.pullRequestIterator('main', 'MERGED')) {
  assert.deepEqual(pullRequest.labels, [], 'merged PRs stay unlabelled so release-please can tag')
}

const versioning = new DefaultVersioningStrategy({ bumpMinorPreMajor: true })
const syncOnly = parseConventionalCommits(
  filterKairoReleaseCommits([syncMerge, releaseTagCommit], kairoTagShas),
  silentLogger
)
assert.equal(
  versioning.bump(Version.parse('0.1.0'), syncOnly).toString(),
  '0.1.1',
  'a sync only cycle may only patch bump for the maintenance line'
)
const withUpstreamNoise = parseConventionalCommits([...kept, upstreamFeature], silentLogger)
assert.equal(
  versioning.bump(Version.parse('0.1.0'), withUpstreamNoise).toString(),
  '0.2.0',
  'without the filter an upstream feature would change the Kairo version'
)

const configFile = 'config/release-please/release-please-config.json'
const manifestFile = 'config/release-please/.release-please-manifest.json'
const config = JSON.parse(readFileSync(configFile, 'utf8'))
const versions = JSON.parse(readFileSync(manifestFile, 'utf8'))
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
assert.equal(parsedManifest.releasedVersions['.'].toString(), '0.1.0')
assert.equal(parsedManifest.repositoryConfig['.'].bumpMinorPreMajor, true)
assert.equal(parsedManifest.repositoryConfig['.'].includeComponentInTag, false)

const simulatedPullRequests = []
const simulationCommits = [syncMerge, upstreamFeature, releaseTagCommit]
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
        content: Buffer.from(JSON.stringify({ name: 'kairo', version: '0.1.0' })).toString('base64')
      }
    }
    throw new Error(`unexpected file ${path}`)
  },
  async *releaseIterator() {
    yield {
      name: 'v0.1.0',
      tagName: 'v0.1.0',
      sha: releaseTagCommit.sha,
      draft: false,
      url: 'https://example.test'
    }
  },
  async *tagIterator() {
    yield { name: 'v0.1.0', sha: releaseTagCommit.sha }
  },
  async *mergeCommitIterator() {
    for (const commit of filterKairoReleaseCommits(simulationCommits, kairoTagShas)) {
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
assert.equal(simulatedPullRequests[0].pullRequest.title, 'chore: release 0.1.1')
assert.match(
  simulatedPullRequests[0].pullRequest.headBranchName,
  /^release-please--branches--main/,
  'the synthetic open-PR label matches the release branch release-please creates'
)
const changelogUpdate = simulatedPullRequests[0].updates.find(
  (update) => update.path === 'CHANGELOG.md'
)
const changelogContent = changelogUpdate.updater.updateContent('')
assert.match(changelogContent, /## \[0\.1\.1\]/)
assert.match(changelogContent, /sync upstream v1\.4\.287/)
assert.doesNotMatch(changelogContent, /upstream feature/)

console.log('[release-please] Kairo commit filter self-test passed')
