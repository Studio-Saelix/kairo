#!/usr/bin/env node
// A pull request title becomes the commit subject on squash, and the merge commit body on a merge
// commit. Release-please reads both, so validate the title before it can drive a version.
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const CONVENTIONAL_TITLE =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9][a-z0-9._/-]*\))?!?: \S/

export const SUPPORTED_TYPES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert'
]

export function validatePullRequestTitle(title) {
  const value = typeof title === 'string' ? title : ''
  if (!value.trim()) {
    return 'pull request title is empty'
  }
  if (value !== value.trim()) {
    return 'pull request title must not start or end with whitespace'
  }
  if (value.length > 120) {
    return 'pull request title must be 120 characters or fewer'
  }
  if (!CONVENTIONAL_TITLE.test(value)) {
    return (
      'pull request title must be a conventional commit, for example ' +
      '"feat(vault): add a workspace" or "chore(sync): sync upstream v1.4.287"; ' +
      `allowed types: ${SUPPORTED_TYPES.join(', ')}`
    )
  }
  return null
}

function main() {
  const title = process.argv[2] ?? process.env.PR_TITLE ?? ''
  const problem = validatePullRequestTitle(title)
  if (problem) {
    console.error(`[pr-title] ${problem}`)
    process.exit(1)
  }
  console.log(`[pr-title] ${title}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
