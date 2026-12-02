import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveObservedTest
} from '../../../shared/miotsu/miotsu-objective-types'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { execFileCaptureToTermination } from '../../git/command-runner/process-capture/exec-file-capture'

const CHECK_TIMEOUT_MS = 15 * 60 * 1000
const OUTPUT_LIMIT = 8_000

export type RepositoryObservation = Readonly<{
  state: 'clean' | 'dirty'
  baseSha: string | null
  changedFiles: readonly string[]
}>

export async function readRepositoryState(
  repoPath: string,
  baseBranch: string,
  headSha: string
): Promise<RepositoryObservation> {
  const status = await gitExecFileAsync(['status', '--porcelain'], { cwd: repoPath })
  const base = await resolveBaseSha(repoPath, baseBranch)
  const changed = await gitExecFileAsync(['diff', '--name-only', `${base}...${headSha}`], {
    cwd: repoPath
  })
  return {
    state: status.stdout.trim().length === 0 ? 'clean' : 'dirty',
    baseSha: base,
    changedFiles: changed.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }
}

async function resolveBaseSha(repoPath: string, baseBranch: string): Promise<string | null> {
  for (const ref of [`origin/${baseBranch}`, baseBranch]) {
    try {
      const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', `${ref}^{commit}`], {
        cwd: repoPath
      })
      return stdout.trim()
    } catch {
      // Try the next ref; a missing remote-tracking branch is not a probe failure by itself.
    }
  }
  return null
}

export async function readPullRequestChecks(
  repoPath: string,
  repository: string,
  number: number,
  headSha: string
): Promise<NonNullable<MiotsuObjectiveObservedEvidence['checks']>> {
  const { stdout } = await ghExecFileAsync(
    [
      'pr',
      'checks',
      String(number),
      '--repo',
      repository,
      '--json',
      'name,state,link,startedAt,completedAt'
    ],
    { cwd: repoPath, idempotent: true }
  ).catch((error: unknown) => {
    if (/no checks reported/i.test(error instanceof Error ? error.message : String(error))) {
      return { stdout: '[]', stderr: '' }
    }
    throw error
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the JSON shape is validated field by field below.
  const rows = JSON.parse(stdout) as unknown
  if (!Array.isArray(rows)) {
    throw new Error('invalid check response')
  }
  return rows.flatMap((row) => {
    if (typeof row !== 'object' || row === null) {
      return []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the JSON row is narrowed by the reads below.
    const value = row as { name?: unknown; state?: unknown; link?: unknown }
    if (typeof value.name !== 'string' || typeof value.state !== 'string') {
      return []
    }
    return [
      {
        name: value.name,
        status: checkStatus(value.state),
        headSha,
        ...(typeof value.link === 'string' && value.link.length > 0 ? { url: value.link } : {})
      }
    ]
  })
}

function checkStatus(state: string): 'passed' | 'failed' | 'skipped' {
  switch (state.toUpperCase()) {
    case 'SUCCESS':
      return 'passed'
    case 'SKIPPED':
    case 'NEUTRAL':
      return 'skipped'
    default:
      return 'failed'
  }
}

type RepositoryCommand = Readonly<{ name: string; command: string; args: readonly string[] }>

export async function runRepositoryChecks(
  repoPath: string,
  headSha: string
): Promise<MiotsuObjectiveObservedTest[]> {
  const commands = await repositoryCommands(repoPath)
  const results: MiotsuObjectiveObservedTest[] = []
  for (const command of commands) {
    try {
      const { stdout, stderr } = await execFileCaptureToTermination(
        command.command,
        [...command.args],
        {
          cwd: repoPath,
          timeout: CHECK_TIMEOUT_MS,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, CI: process.env.CI ?? '1' },
          encoding: 'utf-8'
        }
      )
      results.push({
        command: command.name,
        status: 'passed',
        exitCode: 0,
        headSha,
        output: bounded(`${String(stdout)}${String(stderr)}`)
      })
    } catch (error) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a comparable exec error carries these optional fields.
      const failure = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
      results.push({
        command: command.name,
        status: 'failed',
        ...(typeof failure.code === 'number' ? { exitCode: failure.code } : {}),
        headSha,
        output: bounded(`${String(failure.stdout ?? '')}${String(failure.stderr ?? '')}`)
      })
    }
  }
  return results
}

async function repositoryCommands(repoPath: string): Promise<RepositoryCommand[]> {
  if (!existsSync(join(repoPath, 'package.json'))) {
    return []
  }
  let scripts: Record<string, string> = {}
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: package.json scripts are read as optional strings.
    const parsed = JSON.parse(await readFile(join(repoPath, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>
    }
    scripts = parsed.scripts ?? {}
  } catch {
    return []
  }
  const selected = ['test', 'check:changed', 'check', 'lint', 'typecheck'].filter(
    (name, index, all) => scripts[name] !== undefined && all.indexOf(name) === index
  )
  const packageManager = existsSync(join(repoPath, 'pnpm-lock.yaml'))
    ? 'pnpm'
    : existsSync(join(repoPath, 'yarn.lock'))
      ? 'yarn'
      : 'npm'
  return selected.map((name) => ({
    name,
    command: packageManager,
    args: packageManager === 'yarn' ? [name] : ['run', name]
  }))
}

function bounded(value: string): string {
  return value.length <= OUTPUT_LIMIT ? value : `${value.slice(0, OUTPUT_LIMIT)}…`
}
