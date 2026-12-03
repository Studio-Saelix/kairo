import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { expect, it } from 'vitest'

function workflow(path) {
  return parse(readFileSync(path, 'utf8'))
}

function jobsNeeding(workflowFile, jobId) {
  return Object.entries(workflowFile.jobs)
    .filter(([, job]) => {
      const needs = Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : []
      return needs.includes(jobId)
    })
    .map(([id]) => id)
}

function step(workflowFile, jobId, name) {
  return workflowFile.jobs[jobId].steps.find((candidate) => candidate.name === name)
}

function externalActions(workflowFile) {
  const actions = []
  for (const job of Object.values(workflowFile.jobs)) {
    for (const candidate of job.steps ?? []) {
      if (typeof candidate.uses === 'string' && !candidate.uses.startsWith('./')) {
        actions.push(candidate.uses)
      }
    }
  }
  return actions
}

const PINNED_ACTION = /^[^@\s]+@[0-9a-f]{40}$/

it('runs release-please on main with the org app from the release-automation environment', () => {
  const file = workflow('.github/workflows/release-please.yml')
  expect(file.on.push.branches).toEqual(['main'])
  expect(file.on.workflow_dispatch).toBeDefined()

  const job = file.jobs['release-please']
  expect(job.environment).toBe('release-automation')
  expect(job.permissions.contents).toBe('read')

  const guard = step(file, 'release-please', 'Check release app secrets')
  expect(guard.env.APP_ID).toContain('secrets.APP_ID')
  expect(guard.env.APP_PRIVATE_KEY).toContain('secrets.APP_PRIVATE_KEY')
  expect(guard.run).toContain('exit 1')

  const token = step(file, 'release-please', 'Create GitHub App token')
  expect(token.with['client-id']).toContain('secrets.APP_ID')
  expect(token.with['private-key']).toContain('secrets.APP_PRIVATE_KEY')
  expect(token.with['permission-contents']).toBe('write')
  expect(token.with['permission-pull-requests']).toBe('write')
  expect(token.with['permission-issues']).toBe('read')

  expect(step(file, 'release-please', 'Prove the upstream-sync filter').run).toContain(
    'config/release-please/self-test.mjs'
  )
  expect(step(file, 'release-please', 'Create annotated release tag').run).toContain(
    'create-release-tag.mjs'
  )
  expect(step(file, 'release-please', 'Update release pull request').run).toContain(
    'config/release-please/run.mjs'
  )
  expect(JSON.stringify(file)).not.toContain('KAIRO_UPDATE_SIGNING_KEY')
})

it('creates the annotated tag itself and never lets release-please create one', () => {
  const file = workflow('.github/workflows/release-please.yml')
  const names = file.jobs['release-please'].steps.map((candidate) => candidate.name)
  expect(names.indexOf('Create annotated release tag')).toBeGreaterThan(-1)
  expect(names.indexOf('Create annotated release tag')).toBeLessThan(
    names.indexOf('Update release pull request')
  )

  const runner = readFileSync('config/release-please/run.mjs', 'utf8')
  expect(runner).toContain('createPullRequests')
  expect(runner).not.toContain('createReleases')
  expect(runner).toContain('normalizeKairoReleaseCommit')
  expect(runner).toContain('skipLabeling: true')
  expect(runner).toContain('autorelease: pending')
})

it('pins every third-party action in a job that holds a secret or write token', () => {
  for (const path of [
    '.github/workflows/release-please.yml',
    '.github/workflows/release-linux.yml'
  ]) {
    for (const action of externalActions(workflow(path))) {
      expect(action, `${path} must pin ${action}`).toMatch(PINNED_ACTION)
    }
  }
})

it('keeps release-please configuration on Kairo version zero and a visible sync line', () => {
  const config = JSON.parse(
    readFileSync('config/release-please/release-please-config.json', 'utf8')
  )
  const manifest = JSON.parse(
    readFileSync('config/release-please/.release-please-manifest.json', 'utf8')
  )
  const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version
  const root = config.packages['.']

  expect(manifest['.']).toBe(packageVersion)
  expect(root['release-type']).toBe('node')
  expect(root['package-name']).toBe('kairo')
  expect(root['include-component-in-tag']).toBe(false)
  expect(root['include-v-in-tag']).toBe(true)
  expect(root['bump-minor-pre-major']).toBe(true)
  expect(root['draft-pull-request']).toBe(false)
  expect(root['pull-request-title-pattern']).toBe('chore: release ${version}')
  expect(config['commit-search-depth']).toBeGreaterThanOrEqual(1000)
  expect(root['changelog-sections']).toEqual(
    expect.arrayContaining([{ type: 'chore', section: 'Maintenance' }])
  )
})

it('publishes only after build, draft creation and signature verification', () => {
  const file = workflow('.github/workflows/release-linux.yml')
  expect(file.on.push.tags).toEqual(['v*'])
  expect(file.env.KAIRO_UPDATES_ENABLED).toBe('0')

  expect(
    file.jobs['build-linux'].steps.some((candidate) => candidate.name === 'Sign update artifacts')
  ).toBe(true)
  expect(file.jobs.release.needs).toBe('build-linux')
  expect(file.jobs['verify-release'].needs).toBe('release')
  expect(file.jobs['publish-release'].needs).toBe('verify-release')
  expect(file.jobs['publish-release'].permissions.contents).toBe('write')

  const publishStep = step(file, 'publish-release', 'Publish complete verified draft')
  expect(publishStep.run).toContain('publish-verified-release.mjs')
  expect(JSON.stringify(file.jobs['publish-release'])).not.toContain('KAIRO_UPDATE_SIGNING_KEY')

  const draftStep = step(file, 'release', 'Create or update draft release')
  expect(draftStep.run).toContain('already published')
  expect(draftStep.run).toContain('exit 0')
})

it('never makes the optional changelog feed refresh a release dependency', () => {
  const file = workflow('.github/workflows/release-linux.yml')
  const optional = file.jobs['refresh-changelog-feed']
  expect(optional.needs).toBe('publish-release')
  expect(optional['continue-on-error']).toBe(true)
  expect(jobsNeeding(file, 'refresh-changelog-feed')).toEqual([])
  expect(JSON.stringify(optional)).not.toContain('KAIRO_UPDATE_SIGNING_KEY')
})

it('validates pull request titles inside the required PR aggregate, including edits', () => {
  const file = workflow('.github/workflows/pr.yml')
  expect(file.on.pull_request.types).toContain('edited')
  expect(file.jobs.verify.name).toBe('PR checks passed')

  const checkout = file.jobs.code_paths.steps.find((candidate) => candidate.name === 'Checkout')
  expect(checkout.with['sparse-checkout']).toContain('/config/scripts/release/pr-title/')
  const titleStep = step(file, 'code_paths', 'Check conventional pull request title')
  expect(titleStep.env.PR_TITLE).toContain('github.event.pull_request.title')
  expect(titleStep.run).toContain('config/scripts/release/pr-title/check-pr-title.mjs')
})
