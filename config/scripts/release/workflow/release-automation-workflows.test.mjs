import { readFileSync } from 'node:fs'
import {
  checkPerformanceSection,
  checkProblemSection
} from '../../../../.github/scripts/check-pr-sections.mjs'
import { parse } from 'yaml'
import { expect, it } from 'vitest'
import { classifyPrJobs } from '../../workflow/source-routing/pr-code-change-scope.mjs'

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
  const jobs = workflowFile.jobs ?? { composite: workflowFile.runs }
  const actions = []
  for (const job of Object.values(jobs)) {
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
  const tag = step(file, 'release-please', 'Tag the merged release pull request')
  expect(tag.run).toContain('create-release-tag.mjs')
  expect(tag.run).toContain('--app-author')
  expect(tag.run).toContain('app-token.outputs.app-slug')
  expect(tag.run).toContain('--manifest-file config/release-please/.release-please-manifest.json')
  expect(tag.run).toContain('--changelog-path docs/releases/CHANGELOG.md')
  const checkout = step(file, 'release-please', 'Checkout the event commit')
  expect(checkout.with.ref).toContain('github.sha')
  const update = step(file, 'release-please', 'Update release pull request')
  expect(update.run).toContain('config/release-please/run.mjs')
  expect(update.run).toContain('--head-sha')
  expect(update.run).toContain('--app-author')
  expect(tag.run).not.toContain('grep -Fxq')
  expect(tag.run).toContain('git/ref/tags/')
  expect(JSON.stringify(file)).not.toContain('KAIRO_UPDATE_SIGNING_KEY')
})

it('tags the merged release pull request before the next release-please pass', () => {
  const file = workflow('.github/workflows/release-please.yml')
  const names = file.jobs['release-please'].steps.map((candidate) => candidate.name)
  expect(names.indexOf('Tag the merged release pull request')).toBeGreaterThan(-1)
  expect(names.indexOf('Tag the merged release pull request')).toBeLessThan(
    names.indexOf('Update release pull request')
  )

  const runner = readFileSync('config/release-please/run.mjs', 'utf8')
  expect(runner).toContain('createPullRequests')
  expect(runner).not.toContain('createReleases')
  expect(runner).toContain('readFirstParentCommits')
  expect(runner).toContain('releaseBoundaryForManifest')
  expect(runner).toContain('localFiles')
  expect(runner).toContain('skipLabeling: true')
  expect(runner).toContain('autorelease: pending')
  expect(runner).toContain('--app-author')
})

it('pins every third-party action in a job or composite that holds a secret or write token', () => {
  for (const path of [
    '.github/workflows/release-please.yml',
    '.github/workflows/release-linux.yml'
  ]) {
    for (const action of externalActions(workflow(path))) {
      expect(action, `${path} must pin ${action}`).toMatch(PINNED_ACTION)
    }
  }
  for (const path of [
    '.github/actions/setup-pnpm/action.yml',
    '.github/actions/install-node-dependencies/action.yml',
    '.github/actions/install-mobile-dependencies/action.yml',
    '.github/actions/prepare-native-runtime/action.yml',
    '.github/actions/prepare-wayland-clipboard/action.yml',
    '.github/actions/restore-pnpm-verification/action.yml'
  ]) {
    for (const action of externalActions(workflow(path))) {
      expect(action, `${path} must pin ${action}`).toMatch(PINNED_ACTION)
    }
  }
})

it('excludes the generated changelog from formatting and answers the required section checks', () => {
  const formatter = JSON.parse(readFileSync('.oxfmtrc.json', 'utf8'))
  expect(formatter.ignorePatterns).toContain('docs/releases/CHANGELOG.md')

  const config = JSON.parse(
    readFileSync('config/release-please/release-please-config.json', 'utf8')
  )
  expect(config['pull-request-footer']).toContain('## Performance')
  expect(
    checkPerformanceSection(`release notes\n\n${config['pull-request-footer']}`)
  ).toMatchObject({ ok: true })
  expect(checkProblemSection(`release notes\n\n${config['pull-request-footer']}`)).toMatchObject({
    ok: true
  })
})

it('keeps release-please configuration on Kairo version zero and a changelog outside the root', () => {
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
  expect(root['changelog-path']).toBe('docs/releases/CHANGELOG.md')
  expect(root['include-component-in-tag']).toBe(false)
  expect(root['include-v-in-tag']).toBe(true)
  expect(root['bump-minor-pre-major']).toBe(true)
  expect(root['draft-pull-request']).toBe(false)
  expect(config['always-update']).toBe(true)
  expect(root['pull-request-title-pattern']).toBe('chore: release ${version}')
  expect(root['changelog-sections']).toEqual(
    expect.arrayContaining([{ type: 'chore', section: 'Maintenance' }])
  )
})

it('builds unsigned dry runs and signs only an authorized first-parent release commit', () => {
  const file = workflow('.github/workflows/release-linux.yml')
  expect(file.on.push.tags).toEqual(['v*'])
  expect(file.env.KAIRO_UPDATES_ENABLED).toBe('0')
  expect(file.on.workflow_dispatch.inputs.allow_uncommitted_key).toBeUndefined()

  const resolve = file.jobs['resolve-release']
  expect(resolve.outputs.release_sha).toContain('steps.resolve.outputs.release_sha')
  expect(step(file, 'resolve-release', 'Resolve and validate the tag').run).toContain('EVENT_SHA')
  const authorized = step(file, 'resolve-release', 'Require an authorized release commit')
  expect(authorized.run).toContain('assert-release-commit.mjs')
  expect(authorized.env.RELEASE_APP_AUTHOR).toContain('sencho-quartermaster')

  const build = file.jobs['build-linux']
  expect(build.needs).toBe('resolve-release')
  const checkout = build.steps.find((candidate) => candidate.uses?.startsWith('actions/checkout@'))
  expect(checkout.with.ref).toContain('needs.resolve-release.outputs.release_sha')

  const ancestry = step(file, 'build-linux', 'Require the release commit on first-parent main')
  expect(ancestry.run).toContain('assert-release-commit.mjs')
  expect(ancestry.env.RELEASE_FIRST_PARENT_ONLY).toBe('1')
  expect(ancestry.run).not.toContain('grep -Fxq')
  expect(ancestry.run).not.toContain('rev-list --first-parent')

  const sign = step(file, 'build-linux', 'Sign update artifacts')
  expect(sign.if).toBe("github.event_name == 'push'")
  expect(sign.env.KAIRO_UPDATE_SIGNING_KEY).toContain('secrets.KAIRO_UPDATE_SIGNING_KEY')
  expect(JSON.stringify(file.jobs['build-linux'])).not.toContain('allow_uncommitted_key')
})

it('verifies and publishes in one serialized job with the release id and full inventory', () => {
  const file = workflow('.github/workflows/release-linux.yml')
  expect(file.jobs.release.needs).toEqual(['resolve-release', 'build-linux'])
  expect(file.jobs.release.outputs.release_id).toContain('steps.release.outputs.release_id')
  expect(file.jobs['verify-release']).toBeUndefined()
  expect(file.jobs['publish-release'].needs).toEqual(['resolve-release', 'release'])
  expect(file.jobs['publish-release'].permissions.contents).toBe('write')
  expect(file.jobs['publish-release'].concurrency).toEqual({
    group: 'release-publish',
    'cancel-in-progress': false
  })

  expect(step(file, 'publish-release', 'Download draft release assets').run).toContain(
    'gh release download'
  )
  expect(step(file, 'publish-release', 'Verify manifests, checksums and signatures').run).toContain(
    'verify-linux-artifacts.mjs'
  )

  const publish = step(file, 'publish-release', 'Publish the verified draft')
  expect(publish.run).toContain('publish-verified-release.mjs')
  expect(publish.run).toContain('--release-sha "$RELEASE_SHA"')
  expect(publish.run).toContain('--release-id "$RELEASE_ID"')
  expect(publish.run).toContain('--asset-dir publish-dist')
  expect(publish.run).toContain('refs/tags/${TAG}^{commit}')
  expect(JSON.stringify(file.jobs['publish-release'])).not.toContain('KAIRO_UPDATE_SIGNING_KEY')
  expect(JSON.stringify(file.jobs['publish-release'])).not.toContain('release-verification')

  const draftStep = step(file, 'release', 'Create or update draft release')
  expect(draftStep.run).toContain('already published')
  expect(draftStep.run).toContain('release_id')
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

it('runs the release-please self-test in the required PR aggregate', () => {
  const file = workflow('.github/workflows/pr.yml')
  const job = file.jobs.release_automation
  expect(job).toBeDefined()
  expect(job['timeout-minutes']).toBeLessThan(360)
  expect(
    job.steps.find((candidate) => candidate.name === 'Checkout with full release history').with[
      'fetch-depth'
    ]
  ).toBe(0)
  expect(
    step(file, 'release_automation', 'Prove release automation against this checkout').run
  ).toContain('config/release-please/self-test.mjs')

  expect(file.jobs.verify.needs).toContain('release_automation')
  expect(step(file, 'verify', 'Require successful checks').run).toContain(
    'check_job release_automation'
  )
})

it('routes release path changes to the PR self-test job', () => {
  for (const changed of [
    'config/release-please/self-test.mjs',
    'config/release-please/.release-please-manifest.json',
    'config/scripts/release/versioning/create-release-tag.mjs',
    '.github/workflows/release-please.yml',
    '.github/workflows/release-linux.yml'
  ]) {
    expect(classifyPrJobs([changed]).release_automation, changed).toBe(true)
  }
  expect(classifyPrJobs(['src/main/index.ts']).release_automation).toBe(false)
})
