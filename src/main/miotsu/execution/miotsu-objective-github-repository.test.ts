import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { runRepositoryChecks, parsePullRequestChecks } from './miotsu-objective-github-repository'

const run = promisify(execFile)
let directory: string | null = null

afterEach(async () => {
  if (directory !== null) {
    await rm(directory, { recursive: true, force: true })
    directory = null
  }
})

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd })
  return stdout.trim()
}

async function commit(cwd: string, file: string, value: string): Promise<string> {
  await writeFile(join(cwd, file), value)
  await git(cwd, 'add', file)
  await git(cwd, 'commit', '-m', `add ${file}`)
  return git(cwd, 'rev-parse', 'HEAD')
}

describe('objective repository checks', () => {
  it('does not attribute a check-run without the pinned head to this commit', () => {
    const head = 'a'.repeat(40)
    const checks = parsePullRequestChecks(
      [
        {
          check_runs: [
            { name: 'ci', conclusion: 'success', head_sha: head },
            { name: 'unattributed', conclusion: 'success' },
            { name: 'moved', conclusion: 'success', head_sha: 'b'.repeat(40) }
          ]
        }
      ],
      head
    )
    expect(checks.map((check) => check.name)).toEqual(['ci'])
    expect(checks[0]?.headSha).toBe(head)
  })

  it('refuses to stamp results at a head that is not checked out', async () => {
    directory = await mkdtemp(join(tmpdir(), 'kairo-objective-repo-'))
    await git(directory, 'init')
    await git(directory, 'config', 'user.email', 'test@example.test')
    await git(directory, 'config', 'user.name', 'Test')
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } })
    )
    const first = await commit(directory, 'a.txt', 'a')
    const second = await commit(directory, 'b.txt', 'b')

    const matched = await runRepositoryChecks(directory, second)
    expect(matched.ok).toBe(true)
    if (matched.ok) {
      expect(matched.tests.map((test) => test.headSha)).toEqual([second])
    }

    const mismatched = await runRepositoryChecks(directory, first)
    expect(mismatched.ok).toBe(false)
    if (!mismatched.ok) {
      expect(mismatched.message).toContain(first)
      expect(mismatched.message).toContain(second)
    }
  })
})
