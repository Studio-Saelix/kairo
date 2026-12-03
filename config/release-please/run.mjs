#!/usr/bin/env node
// Runs release-please's release-PR pass against a filtered commit history. Kairo keeps upstream
// syncs as merge commits, and release-please does not follow first parents, so the filter is what
// keeps the upstream commits an ordinary sync brings in out of the Kairo changelog and version.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { GitHub, Manifest } from 'release-please'
import { normalizeKairoReleaseCommit } from '../scripts/release/release-please/kairo-commit-filter.mjs'
import { parseKairoReleaseTags } from '../scripts/release/versioning/kairo-release-tags.mjs'

const DEFAULTS = {
  configFile: 'config/release-please/release-please-config.json',
  manifestFile: 'config/release-please/.release-please-manifest.json',
  targetBranch: 'main'
}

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
  return options
}

/** Release tag commit SHAs are allowed even when an older release predates the pull-request flow. */
export function kairoTagCommitShas(repoRoot = process.cwd()) {
  const refs = execFileSync(
    'git',
    ['for-each-ref', 'refs/tags', '--format=%(refname)%09%(objecttype)%09%(contents:subject)'],
    { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  )
  const shas = new Set()
  for (const tag of parseKairoReleaseTags(refs)) {
    const sha = execFileSync('git', ['rev-parse', `refs/tags/${tag}^{commit}`], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    shas.add(sha)
  }
  return shas
}

const RELEASE_BRANCH_PREFIX = 'release-please--branches'
const RELEASE_LABEL = 'autorelease: pending'

export function filteredScm(github, kairoTagShas) {
  const filteredIterator = async function* (targetBranch, options) {
    for await (const commit of github.mergeCommitIterator(targetBranch, options)) {
      const normalized = normalizeKairoReleaseCommit(commit, kairoTagShas)
      if (normalized) {
        yield normalized
      }
    }
  }
  // The App has Issues read, not write. release-please uses a label only to find its own open PR,
  // so mark the release branch in memory instead of writing a label it cannot add.
  const filteredPullRequests = async function* (targetBranch, status, maxResults, includeFiles) {
    for await (const pullRequest of github.pullRequestIterator(
      targetBranch,
      status,
      maxResults,
      includeFiles
    )) {
      const labels = pullRequest.labels ?? []
      const isOpenReleasePullRequest =
        status === 'OPEN' &&
        pullRequest.headBranchName?.startsWith(RELEASE_BRANCH_PREFIX) &&
        !labels.includes(RELEASE_LABEL)
      yield isOpenReleasePullRequest
        ? { ...pullRequest, labels: [...labels, RELEASE_LABEL] }
        : pullRequest
    }
  }
  return new Proxy(github, {
    get(target, property) {
      if (property === 'mergeCommitIterator') {
        return filteredIterator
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

export async function run(options, { log = console.log } = {}) {
  const [owner, repo] = options.repo.split('/')
  const github = await GitHub.create({
    owner,
    repo,
    token: options.token,
    defaultBranch: options.targetBranch
  })
  const scm = filteredScm(github, kairoTagCommitShas())
  const manifest = await Manifest.fromManifest(
    scm,
    options.targetBranch,
    options.configFile,
    options.manifestFile,
    { skipLabeling: true, labels: [RELEASE_LABEL] }
  )
  const pullRequests = await manifest.createPullRequests()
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
