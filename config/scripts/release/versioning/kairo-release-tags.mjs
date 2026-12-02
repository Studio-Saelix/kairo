import { execFileSync } from 'node:child_process'
import { KAIRO_RELEASE_TAG_SUBJECT_PREFIX } from './assert-release-tag.mjs'

/**
 * Kairo tags are annotated with a Kairo marker so inherited upstream tags, and future upstream tags
 * with higher numbers, never enter Kairo's release line. Stable desktop tags only.
 */
export function parseKairoReleaseTags(refOutput) {
  const tags = []
  for (const line of refOutput.split(/\r?\n/)) {
    const parts = line.split('\t')
    if (parts.length < 3) {
      continue
    }
    const [tag, objectType, subject] = parts
    if (
      objectType === 'tag' &&
      /^v\d+\.\d+\.\d+$/.test(tag) &&
      subject.startsWith(KAIRO_RELEASE_TAG_SUBJECT_PREFIX)
    ) {
      tags.push(tag)
    }
  }
  return tags
}

export function listKairoStableReleaseTags(repoRoot) {
  const output = execFileSync(
    'git',
    [
      'for-each-ref',
      'refs/tags',
      '--format=%(refname:short)%09%(objecttype)%09%(contents:subject)'
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }
  )
  return parseKairoReleaseTags(output)
}
