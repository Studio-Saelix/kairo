// Bounded first-parent membership. Full `rev-list` output exceeds Node's default subprocess buffer
// on current main, so compare counts around the commit instead of capturing the whole history.
import { execFileSync } from 'node:child_process'
import process from 'node:process'

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore']
  })
}

export function isOnFirstParentLine(sha, { cwd = process.cwd(), head = 'HEAD' } = {}) {
  const headSha = git(['rev-parse', head], cwd).trim()
  if (sha === headSha) {
    return true
  }
  try {
    git(['merge-base', '--is-ancestor', sha, headSha], cwd)
  } catch {
    return false
  }
  let parent
  try {
    parent = git(['rev-parse', `${sha}^`], cwd).trim()
  } catch {
    // The root commit is always the end of the first-parent chain.
    return true
  }
  const withoutSha = Number(
    git(['rev-list', '--first-parent', '--count', `${sha}..${headSha}`], cwd)
  )
  const withoutParent = Number(
    git(['rev-list', '--first-parent', '--count', `${parent}..${headSha}`], cwd)
  )
  return withoutParent === withoutSha + 1
}
