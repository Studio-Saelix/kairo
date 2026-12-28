import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { restoreGitCheckpoint } from './git-checkpoint-restore'
import { listGitCheckpointRestore } from './git-checkpoint-restore-list'

const run = promisify(execFile)
const REF = 'refs/orca/test/checkpoint'
let repo = ''
const file = (name: string): string => path.join(repo, name)

beforeEach(async () => {
  repo = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-ckpt-list-')))
  const git = (...args: string[]) => run('git', args, { cwd: repo })
  await git('init', '-q')
  await git('config', 'user.email', 'test@example.com')
  await git('config', 'user.name', 'Test')
  await writeFile(file('.gitignore'), 'ignored.txt\n')
  await writeFile(file('kept.txt'), 'kept\n')
  await writeFile(file('edited.txt'), 'before\n')
  await mkdir(file('src'))
  await writeFile(file('src/deleted.txt'), 'here\n')
  await git('add', '-A')
  await git('commit', '-qm', 'start')
  await writeFile(file('untracked before.txt'), 'draft\n')
  await captureGitCheckpoint({ cwd: repo }, REF)
})

afterEach(async () => {
  await rm(repo, { recursive: true, force: true })
})

describe('listGitCheckpointRestore', () => {
  it('lists what a restore then changes, and touches nothing itself', async () => {
    await writeFile(file('edited.txt'), 'after\n')
    await writeFile(file('untracked before.txt'), 'changed\n')
    await rm(file('src/deleted.txt'))
    await writeFile(file('new.txt'), 'new\n')
    await writeFile(file('ignored.txt'), 'mine\n')

    const changes = await listGitCheckpointRestore({ cwd: repo }, REF)
    expect(changes).toEqual([
      { path: 'edited.txt', change: 'restore' },
      { path: 'new.txt', change: 'remove' },
      { path: 'src/deleted.txt', change: 'restore' },
      { path: 'untracked before.txt', change: 'restore' }
    ])
    expect(await readFile(file('edited.txt'), 'utf8')).toBe('after\n')
    expect(await readFile(file('new.txt'), 'utf8')).toBe('new\n')

    await restoreGitCheckpoint({ cwd: repo }, REF)
    expect((await readdir(repo)).toSorted()).toEqual([
      '.git',
      '.gitignore',
      'edited.txt',
      'ignored.txt',
      'kept.txt',
      'src',
      'untracked before.txt'
    ])
    expect(await listGitCheckpointRestore({ cwd: repo }, REF)).toEqual([])
  })

  it('names files from the folder the chat works in', async () => {
    await captureGitCheckpoint({ cwd: file('src') }, `${REF}-src`)
    await writeFile(file('src/deleted.txt'), 'changed\n')
    await writeFile(file('kept.txt'), 'outside\n')
    expect(await listGitCheckpointRestore({ cwd: file('src') }, `${REF}-src`)).toEqual([
      { path: 'deleted.txt', change: 'restore' }
    ])
  })

  it('says when the checkpoint is gone', async () => {
    expect(await listGitCheckpointRestore({ cwd: repo }, 'refs/orca/test/none')).toBeNull()
  })
})
