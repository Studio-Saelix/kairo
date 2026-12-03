#!/usr/bin/env node
// Runs release-please's release-PR pass against the first-parent Kairo line. An upstream sync merge
// contributes its second-parent history to Git but not to this range, so upstream commits cannot
// reach the changelog or version. The range is bounded by the peeled latest annotated Kairo tag.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { GitHub, Manifest } from 'release-please'
import {
  isReleaseAppPullRequest,
  normalizeKairoReleaseCommit,
  parsePullRequestNumber,
  readFirstParentCommits,
  releaseBoundaryForManifest,
  releaseBranchFor
} from '../scripts/release/release-please/kairo-commit-filter.mjs'
import { releaseSnapshotMarker } from '../scripts/release/versioning/release-snapshot.mjs'

const DEFAULTS = {
  configFile: 'config/release-please/release-please-config.json',
  manifestFile: 'config/release-please/.release-please-manifest.json',
  targetBranch: 'main'
}

const RELEASE_LABEL = 'autorelease: pending'

export function parseArguments(argv) {
  const options = { ...DEFAULTS }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    switch (argument) {
      case '--token':
        options.token = argv[++index]
        break
      case '--repo':
        options.repo = argv[++index]
        break
      case '--target-branch':
        options.targetBranch = argv[++index]
        break
      case '--config-file':
        options.configFile = argv[++index]
        break
      case '--manifest-file':
        options.manifestFile = argv[++index]
        break
      case '--app-author':
        options.appAuthor = argv[++index]
        break
      case '--head-sha':
        options.headSha = argv[++index]
        break
      default:
        throw new Error(`unknown argument: ${argument}`)
    }
  }
  if (!options.token) {
    throw new Error('--token is required')
  }
  if (!options.repo || !options.repo.includes('/')) {
    throw new Error('--repo must be owner/repo')
  }
  if (!options.appAuthor) {
    throw new Error('--app-author is required')
  }
  return options
}

// REST, not the manifest's GraphQL history, so the head repository and merge SHA are explicit.
export async function lookupPullRequest(github, number) {
  const { data } = await github.getGitHubApi().octokit.pulls.get({
    owner: github.repository.owner,
    repo: github.repository.repo,
    pull_number: number
  })
  return {
    sha: data.merge_commit_sha ?? undefined,
    number: data.number,
    baseBranchName: data.base.ref,
    headBranchName: data.head.ref,
    headRepositoryFullName: data.head.repo?.full_name,
    mergeCommitOid: data.merge_commit_sha ?? undefined,
    title: data.title,
    body: data.body ?? '',
    labels: (data.labels ?? []).map((label) => label.name ?? '').filter(Boolean),
    files: [],
    authorLogin: data.user?.login
  }
}

export function commitIdentity(commit, pullRequest) {
  if (!pullRequest || pullRequest.mergeCommitOid !== commit.sha) {
    return commit
  }
  return { ...commit, pullRequest }
}

export async function* firstParentReleaseCommits({
  github,
  cwd = process.cwd(),
  lookup = lookupPullRequest,
  boundary
}) {
  const commits = readFirstParentCommits(cwd, boundary)
  const cache = new Map()
  for (const commit of commits) {
    const number = parsePullRequestNumber(commit.message)
    if (!number) {
      yield commit
      continue
    }
    if (!cache.has(number)) {
      cache.set(
        number,
        lookup(github, number).catch(() => null)
      )
    }
    const pullRequest = await cache.get(number)
    yield pullRequest ? commitIdentity(commit, pullRequest) : commit
  }
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

// Config, manifest and package reads come from the same checked-out commit as the history range.
// Reading them from live main mixed two versions when a push raced the API.
function localFiles(github, { cwd, headSha }) {
  const show = (path) => {
    try {
      return git(['show', `${headSha}:${path}`], cwd)
    } catch {
      throw new Error(`${path} cannot be read at ${headSha}`)
    }
  }
  return new Proxy(github, {
    get(target, property) {
      if (property === 'getFileJson') {
        return async (path) => JSON.parse(show(path))
      }
      if (property === 'getFileContents' || property === 'getFileContentsOnBranch') {
        return async (path) => ({
          content: Buffer.from(show(path)).toString('base64')
        })
      }
      const value = target[property]
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

export function filteredScm(
  github,
  { appAuthor, boundary, cwd = process.cwd(), targetBranch = 'main' }
) {
  const context = {
    owner: github.repository.owner,
    repo: github.repository.repo,
    targetBranch
  }
  const headRepositoryFullName = `${context.owner}/${context.repo}`
  const expectedBranch = releaseBranchFor(targetBranch)

  const commitIterator = async function* () {
    for await (const commit of firstParentReleaseCommits({ github, cwd, boundary })) {
      yield normalizeKairoReleaseCommit(commit, context)
    }
  }

  // The App has Issues read, not write. release-please uses a label only to find its own open PR,
  // so mark the exact release branch in memory instead of writing a label it cannot add.
  const filteredPullRequests = async function* (branch, status, maxResults, includeFiles) {
    for await (const pullRequest of github.pullRequestIterator(
      branch,
      status,
      maxResults,
      includeFiles
    )) {
      const isReleaseBranch =
        pullRequest.headBranchName === expectedBranch ||
        pullRequest.headBranchName?.startsWith('release-please--branches--')
      if (!isReleaseBranch) {
        yield pullRequest
        continue
      }
      const details = await lookupPullRequest(github, pullRequest.number).catch(() => null)
      const trusted = isReleaseAppPullRequest(details, {
        headRepositoryFullName,
        targetBranch,
        appAuthor
      })
      if (!trusted) {
        continue
      }
      if (status !== 'OPEN' || pullRequest.headBranchName !== expectedBranch) {
        yield pullRequest
        continue
      }
      const labels = pullRequest.labels ?? []
      yield labels.includes(RELEASE_LABEL)
        ? pullRequest
        : { ...pullRequest, labels: [...labels, RELEASE_LABEL] }
    }
  }

  return new Proxy(github, {
    get(target, property) {
      if (property === 'mergeCommitIterator') {
        return commitIterator
      }
      if (property === 'pullRequestIterator') {
        return filteredPullRequests
      }
      const value = target[property]
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

function writeGithubOutputs(pullRequests) {
  if (!process.env.GITHUB_OUTPUT) {
    return
  }
  const numbers = pullRequests.filter(Boolean).map((pullRequest) => pullRequest.number)
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `prs_created=${numbers.length > 0}\npr_numbers=${numbers.join(',')}\n`
  )
}

// release-please builds its branch from live main, while notes come from the event snapshot. If a
// feature landed between the two, the branch base differs and the release would omit it. Fail now,
// then the next main push regenerates the branch from the newer snapshot.
export async function assertReleaseBranchBase({ github, pullRequests, headSha }) {
  const octokit = github.getGitHubApi().octokit
  for (const pullRequest of pullRequests.filter(
    (candidate) => candidate?.number > 0 && candidate?.headBranchName
  )) {
    const ref = await octokit.git.getRef({
      owner: github.repository.owner,
      repo: github.repository.repo,
      ref: `heads/${pullRequest.headBranchName}`
    })
    const commit = await octokit.git.getCommit({
      owner: github.repository.owner,
      repo: github.repository.repo,
      commit_sha: ref.data.object.sha
    })
    const parent = commit.data.parents?.[0]?.sha
    if (parent !== headSha) {
      throw new Error(
        `release pull request #${pullRequest.number} branch was created from ${parent}, ` +
          `not the notes snapshot ${headSha}; rerun after main settles`
      )
    }
  }
}

export async function markReleaseSnapshot({ github, pullRequests, headSha }) {
  const octokit = github.getGitHubApi().octokit
  for (const pullRequest of pullRequests.filter(
    (candidate) => candidate?.number > 0 && candidate?.body
  )) {
    const body = `${pullRequest.body.trimEnd()}\n\n${releaseSnapshotMarker(headSha)}\n`
    await octokit.pulls.update({
      owner: github.repository.owner,
      repo: github.repository.repo,
      pull_number: pullRequest.number,
      body
    })
  }
}

export async function run(options, { log = console.log, cwd = process.cwd() } = {}) {
  const headSha = options.headSha ?? git(['rev-parse', 'HEAD'], cwd).trim()
  const checkedOut = git(['rev-parse', 'HEAD'], cwd).trim()
  if (headSha !== checkedOut) {
    throw new Error(`requested head ${headSha} is not the checked-out commit ${checkedOut}`)
  }
  const boundary = releaseBoundaryForManifest({ manifestPath: options.manifestFile, cwd })
  const [owner, repo] = options.repo.split('/')
  const github = await GitHub.create({
    owner,
    repo,
    token: options.token,
    defaultBranch: options.targetBranch
  })
  const scm = localFiles(
    filteredScm(github, {
      appAuthor: options.appAuthor,
      boundary,
      cwd,
      targetBranch: options.targetBranch
    }),
    { cwd, headSha }
  )
  const manifest = await Manifest.fromManifest(
    scm,
    options.targetBranch,
    options.configFile,
    options.manifestFile,
    { skipLabeling: true, labels: [RELEASE_LABEL] }
  )
  const pullRequests = await manifest.createPullRequests()
  await assertReleaseBranchBase({ github, pullRequests, headSha })
  await markReleaseSnapshot({ github, pullRequests, headSha })
  writeGithubOutputs(pullRequests)
  if (pullRequests.length === 0) {
    log('[release-please] no release pull request changes')
  }
  for (const pullRequest of pullRequests.filter(Boolean)) {
    log(`[release-please] release pull request #${pullRequest.number}: ${pullRequest.title}`)
  }
  return pullRequests
}

async function main() {
  await run(parseArguments(process.argv.slice(2)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[release-please] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
