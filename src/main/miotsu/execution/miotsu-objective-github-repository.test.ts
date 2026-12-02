import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  parsePullRequestChecks,
  readProviderPullRequestDiff,
  runRepositoryChecks
} from './miotsu-objective-github-repository'
import { objectiveDiffViolation } from './miotsu-objective-path-allowlist'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

const run = promisify(execFile)
let directory: string | null = null

afterEach(async () => {
  vi.mocked(ghExecFileAsync).mockReset()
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
  const path = join(cwd, file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, value)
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

  it('keeps the out-of-allowlist provider file when the local base ref is moved', async () => {
    directory = await mkdtemp(join(tmpdir(), 'kairo-objective-repo-'))
    await git(directory, 'init', '-b', 'main')
    await git(directory, 'config', 'user.email', 'test@example.test')
    await git(directory, 'config', 'user.name', 'Test')
    const base = await commit(directory, 'README.md', 'base')
    await git(directory, 'checkout', '-b', 'feat/objective')
    const hiddenBase = await commit(directory, 'secret/out.ts', 'secret')
    const head = await commit(directory, 'src/ok.ts', 'ok')
    await git(directory, 'update-ref', 'refs/remotes/origin/main', hiddenBase)

    const localDiff = await git(directory, 'diff', '--name-only', `origin/main...${head}`)
    expect(localDiff).toBe('src/ok.ts')

    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      const endpoint = args.find((arg) => arg.startsWith('repos/')) ?? ''
      if (endpoint.includes('/files')) {
        return {
          stdout: JSON.stringify([[{ filename: 'secret/out.ts' }, { filename: 'src/ok.ts' }]]),
          stderr: ''
        }
      }
      return {
        stdout: JSON.stringify({ head: { sha: head }, base: { ref: 'main', sha: base } }),
        stderr: ''
      }
    })

    const provider = await readProviderPullRequestDiff(directory, 'acme/miotsu', 7, 'main', head)
    expect(provider.changedFiles).toEqual(['secret/out.ts', 'src/ok.ts'])
    const violation = objectiveDiffViolation(provider.changedFiles, ['src/**'], 200)
    expect(violation).toContain('secret/out.ts')
    expect(violation).toContain('path_not_allowed')
  })

  it('treats an unreadable or mispinned provider diff as an error, never an empty list', async () => {
    directory = await mkdtemp(join(tmpdir(), 'kairo-objective-repo-'))
    await git(directory, 'init', '-b', 'main')
    await git(directory, 'config', 'user.email', 'test@example.test')
    await git(directory, 'config', 'user.name', 'Test')
    const base = await commit(directory, 'README.md', 'base')
    const head = await commit(directory, 'src/ok.ts', 'ok')

    vi.mocked(ghExecFileAsync).mockRejectedValueOnce(new Error('provider unavailable'))
    await expect(
      readProviderPullRequestDiff(directory, 'acme/miotsu', 7, 'main', head)
    ).rejects.toThrow('provider unavailable')

    vi.mocked(ghExecFileAsync).mockResolvedValueOnce({
      stdout: JSON.stringify({
        head: { sha: 'b'.repeat(40) },
        base: { ref: 'main', sha: base }
      }),
      stderr: ''
    })
    await expect(
      readProviderPullRequestDiff(directory, 'acme/miotsu', 7, 'main', head)
    ).rejects.toThrow('not the pinned')
  })
})
