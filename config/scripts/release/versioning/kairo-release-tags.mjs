import { execFileSync } from 'node:child_process'
import { KAIRO_RELEASE_TAG_SUBJECT_PREFIX } from './assert-release-tag.mjs'

/**
 * Kairo tags are annotated with a Kairo marker so inherited upstream tags, and future upstream tags
 * with higher numbers, never enter Kairo's release line. Stable desktop tags only.
 */
export function parseKairoReleaseTags(refOutput) {
  const tags = []
  for (const line of refOutput.split(/\r?\n/)) {
    const separator = line.indexOf('\t')
    if (separator === -1) {
      continue
    }
    const tag = line.slice(0, separator).trim()
    const subject = line.slice(separator + 1).trim()
    if (/^v\d+\.\d+\.\d+$/.test(tag) && subject.startsWith(KAIRO_RELEASE_TAG_SUBJECT_PREFIX)) {
      tags.push(tag)
    }
  }
  return tags
}

export function listKairoStableReleaseTags(repoRoot) {
  const output = execFileSync(
    'git',
    ['for-each-ref', 'refs/tags', '--format=%(refname:short)%09%(contents:subject)'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }
  )
  return parseKairoReleaseTags(output)
}
