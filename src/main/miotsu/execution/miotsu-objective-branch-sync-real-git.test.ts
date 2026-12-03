import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  resetObjectiveBranchAtPath,
  syncObjectiveBranchAtPath
} from './miotsu-objective-branch-sync'

describe('objective branch sync against real git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function repository(
    branchFileText: string,
    mainChange: Readonly<{ file: string; text: string }>
  ) {
    const root = mkdtempSync(join(tmpdir(), 'kairo-objective-sync-'))
    tempPaths.push(root)
    const remotePath = join(root, 'remote.git')
    const repoPath = join(root, 'repo')
    execFileSync('git', ['init', '--quiet', '--bare', remotePath])
    execFileSync('git', ['init', '--quiet', '-b', 'main', repoPath])
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    const write = (file: string, text: string) => writeFileSync(join(repoPath, file), text)
    git('config', 'user.name', 'Kairo Test')
    git('config', 'user.email', 'orca@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('config', 'core.hooksPath', '.git/no-hooks')
    git('remote', 'add', 'origin', remotePath)
    mkdirSync(join(repoPath, 'src'), { recursive: true })
    write('src/math.js', 'export const value = 1\n')
    git('add', '.')
    git('commit', '--quiet', '-m', 'base')
    git('push', '--quiet', '-u', 'origin', 'main')
    git('checkout', '--quiet', '-b', 'accept/a4')
    write('src/math.js', branchFileText)
    git('commit', '--quiet', '-am', 'worker change')
    git('push', '--quiet', '-u', 'origin', 'accept/a4')
    git('checkout', '--quiet', 'main')
    write(mainChange.file, mainChange.text)
    git('add', '.')
    git('commit', '--quiet', '-m', 'other main change')
    git('push', '--quiet', 'origin', 'main')
    git('checkout', '--quiet', 'accept/a4')
    return { repoPath, git, branchHead: git('rev-parse', 'HEAD').trim() }
  }

  it('drops an already-squash-merged worker commit and bases the branch on the merged head', async () => {
    const { repoPath, git, branchHead } = repository('export const value = 2\n', {
      file: 'src/other.js',
      text: 'export const other = 1\n'
    })
    // Squash-merge the worker's commit into main, exactly as the objective gate does.
    git('checkout', '--quiet', 'main')
    git('merge', '--quiet', '--squash', 'accept/a4')
    git('commit', '--quiet', '-m', 'squash worker change')
    const mergeSha = git('rev-parse', 'HEAD').trim()
    git('push', '--quiet', 'origin', 'main')
    git('checkout', '--quiet', 'accept/a4')

    const synced = await syncObjectiveBranchAtPath(repoPath, {
      repository: 'acme/miotsu',
      branch: 'accept/a4',
      baseBranch: 'main',
      requiredMergeShas: [mergeSha],
      runTests: false
    })

    expect(synced).toMatchObject({ ok: true, baseSha: mergeSha, headSha: mergeSha })
    expect(git('rev-parse', 'HEAD').trim()).toBe(mergeSha)
    expect(git('rev-parse', 'origin/accept/a4').trim()).toBe(mergeSha)
    expect(git('rev-parse', 'origin/accept/a4').trim()).not.toBe(branchHead)
    expect(git('status', '--porcelain').trim()).toBe('')
  })

  it('drops a failed attempt commit by resetting the branch to the fetched base', async () => {
    const { repoPath, git, branchHead } = repository('export const value = 2\n', {
      file: 'src/other.js',
      text: 'export const other = 1\n'
    })
    const base = git('rev-parse', 'origin/main').trim()

    const reset = await resetObjectiveBranchAtPath(repoPath, {
      branch: 'accept/a4',
      baseBranch: 'main'
    })

    expect(reset).toMatchObject({ ok: true, baseSha: base, reset: true })
    expect(git('rev-parse', 'HEAD').trim()).toBe(base)
    expect(git('rev-parse', 'origin/accept/a4').trim()).toBe(base)
    expect(git('rev-parse', 'HEAD').trim()).not.toBe(branchHead)
    expect(git('show', 'HEAD:src/math.js')).toBe('export const value = 1\n')
    expect(git('status', '--porcelain').trim()).toBe('')
  })

  it('refuses a base that does not contain the recorded prerequisite merge', async () => {
    const { repoPath } = repository('export const value = 2\n', {
      file: 'src/other.js',
      text: 'export const other = 1\n'
    })
    const synced = await syncObjectiveBranchAtPath(repoPath, {
      repository: 'acme/miotsu',
      branch: 'accept/a4',
      baseBranch: 'main',
      requiredMergeShas: ['f'.repeat(40)],
      runTests: false
    })
    expect(synced).toMatchObject({ ok: false, code: 'base_missing_merge' })
  })

  it('reports the files of a genuine rebase conflict and restores the branch', async () => {
    const { repoPath, git, branchHead } = repository('export const value = 2\n', {
      file: 'src/math.js',
      text: 'export const value = 3\n'
    })
    const synced = await syncObjectiveBranchAtPath(repoPath, {
      repository: 'acme/miotsu',
      branch: 'accept/a4',
      baseBranch: 'main',
      requiredMergeShas: [],
      runTests: false
    })
    expect(synced.ok).toBe(false)
    if (!synced.ok) {
      expect(synced.code).toBe('sync_conflict')
      expect(synced.conflictingFiles).toContain('src/math.js')
    }
    expect(git('rev-parse', 'HEAD').trim()).toBe(branchHead)
    expect(git('status', '--porcelain').trim()).toBe('')
  })
})
