import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveObservedTest
} from '../../../shared/miotsu/miotsu-objective-types'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { runProcess } from '@orca/process-host'

const CHECK_TIMEOUT_MS = 15 * 60 * 1000
const OUTPUT_LIMIT = 8_000

export type RepositoryObservation = Readonly<{
  state: 'clean' | 'dirty'
}>

/** Only the local working tree is observed locally; changed files always come from the provider. */
export async function readWorkingTreeState(repoPath: string): Promise<RepositoryObservation> {
  const status = await gitExecFileAsync(['status', '--porcelain'], { cwd: repoPath })
  return { state: status.stdout.trim().length === 0 ? 'clean' : 'dirty' }
}

export type ProviderPullRequestDiff = Readonly<{
  baseSha: string | null
  changedFiles: readonly string[]
}>

export type ObservedRepositoryState = Readonly<{
  state: 'clean' | 'dirty'
  baseSha: string | null
  changedFiles: readonly string[]
}>

/** One observation needs the local working-tree state and the provider's pinned diff together. */
export async function readObservedRepositoryState(
  repoPath: string,
  repository: string,
  number: number,
  baseBranch: string,
  headSha: string
): Promise<ObservedRepositoryState> {
  const workingTree = await readWorkingTreeState(repoPath)
  const diff = await readProviderPullRequestDiff(repoPath, repository, number, baseBranch, headSha)
  return { state: workingTree.state, baseSha: diff.baseSha, changedFiles: diff.changedFiles }
}

/**
 * The changed-file list and budget are read from the provider's pull request at the pinned head.
 * Rewriting local `origin/<base>` cannot hide files; an unreadable diff is an error, not [].
 */
export async function readProviderPullRequestDiff(
  repoPath: string,
  repository: string,
  number: number,
  baseBranch: string,
  headSha: string
): Promise<ProviderPullRequestDiff> {
  const { stdout: viewStdout } = await ghExecFileAsync(
    ['api', `repos/${repository}/pulls/${number}`],
    { cwd: repoPath, idempotent: true }
  )
  const view = parsePullRequestIdentity(viewStdout)
  if (view.headSha !== headSha) {
    throw new Error(`the pull request head is ${view.headSha}, not the pinned ${headSha}`)
  }
  if (view.baseBranch !== baseBranch) {
    throw new Error(`the pull request targets ${view.baseBranch}, not the pinned ${baseBranch}`)
  }
  const { stdout } = await ghExecFileAsync(
    ['api', `repos/${repository}/pulls/${number}/files?per_page=100`, '--paginate', '--slurp'],
    { cwd: repoPath, idempotent: true }
  )
  const changedFiles = parsePullRequestFiles(stdout)
  // Re-read after the file pages so a head move during pagination cannot attribute another diff.
  const { stdout: afterStdout } = await ghExecFileAsync(
    ['api', `repos/${repository}/pulls/${number}`],
    { cwd: repoPath, idempotent: true }
  )
  const after = parsePullRequestIdentity(afterStdout)
  if (after.headSha !== headSha) {
    throw new Error(`the pull request head moved to ${after.headSha} during the diff read`)
  }
  return { baseSha: view.baseSha, changedFiles }
}

function parsePullRequestIdentity(stdout: string): {
  headSha: string
  baseBranch: string
  baseSha: string | null
} {
  const parsed: unknown = JSON.parse(stdout)
  if (!isRecord(parsed)) {
    throw new Error('invalid pull request response')
  }
  const head = parsed.head
  const base = parsed.base
  if (!isRecord(head)) {
    throw new Error('pull request response names no head')
  }
  if (!isRecord(base)) {
    throw new Error('pull request response names no base')
  }
  if (typeof head.sha !== 'string' || typeof base.ref !== 'string') {
    throw new Error('pull request response has no head commit or base branch')
  }
  return {
    headSha: head.sha,
    baseBranch: base.ref,
    baseSha: typeof base.sha === 'string' ? base.sha : null
  }
}

function parsePullRequestFiles(stdout: string): string[] {
  const pages: unknown = JSON.parse(stdout)
  if (!Array.isArray(pages)) {
    throw new Error('invalid pull request files response')
  }
  const files: string[] = []
  for (const page of pages) {
    if (!Array.isArray(page)) {
      throw new Error('invalid pull request files page')
    }
    for (const entry of page) {
      if (!isRecord(entry) || typeof entry.filename !== 'string') {
        throw new Error('pull request file has no filename')
      }
      files.push(entry.filename)
    }
  }
  return files
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Checks belong to the exact commit the caller pinned, never to whatever `gh pr checks` last saw. */
export async function readPullRequestChecks(
  repoPath: string,
  repository: string,
  _number: number,
  headSha: string
): Promise<NonNullable<MiotsuObjectiveObservedEvidence['checks']>> {
  const { stdout } = await ghExecFileAsync(
    ['api', `repos/${repository}/commits/${headSha}/check-runs`, '--paginate', '--slurp'],
    { cwd: repoPath, idempotent: true }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paginated payload is validated by the reads below.
  const pages = JSON.parse(stdout) as unknown
  return parsePullRequestChecks(pages, headSha)
}

/** Only a check-run that names the pinned head is a CI result for that head. */
export function parsePullRequestChecks(
  pages: unknown,
  headSha: string
): NonNullable<MiotsuObjectiveObservedEvidence['checks']> {
  if (!Array.isArray(pages)) {
    throw new Error('invalid check-run response')
  }
  const rows: unknown[] = []
  for (const page of pages) {
    if (typeof page === 'object' && page !== null && 'check_runs' in page) {
      const runs = page.check_runs
      if (Array.isArray(runs)) {
        rows.push(...runs)
      }
    }
  }
  return rows.flatMap((row) => {
    if (typeof row !== 'object' || row === null) {
      return []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the JSON row is narrowed by the reads below.
    const value = row as {
      name?: unknown
      conclusion?: unknown
      html_url?: unknown
      head_sha?: unknown
    }
    if (typeof value.name !== 'string') {
      return []
    }
    // A check-run without the provider's head is not this commit's CI result.
    if (value.head_sha !== headSha) {
      return []
    }
    return [
      {
        name: value.name,
        status: conclusionStatus(value.conclusion),
        headSha,
        ...(typeof value.html_url === 'string' && value.html_url.length > 0
          ? { url: value.html_url }
          : {})
      }
    ]
  })
}

function conclusionStatus(conclusion: unknown): 'passed' | 'failed' | 'skipped' {
  switch (typeof conclusion === 'string' ? conclusion.toLowerCase() : '') {
    case 'success':
      return 'passed'
    case 'neutral':
    case 'skipped':
      return 'skipped'
    default:
      return 'failed'
  }
}

type RepositoryCommand = Readonly<{ name: string; command: string; args: readonly string[] }>

export type RepositoryChecksObservation =
  | { ok: true; tests: MiotsuObjectiveObservedTest[] }
  | { ok: false; message: string }

/** Verifies the exact head is checked out before claiming any result was produced there. */
export async function readCheckedOutHead(repoPath: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd: repoPath })
    return stdout.trim()
  } catch {
    return null
  }
}

export async function runRepositoryChecks(
  repoPath: string,
  headSha: string
): Promise<RepositoryChecksObservation> {
  const checkedOut = await readCheckedOutHead(repoPath)
  if (checkedOut === null || checkedOut !== headSha) {
    return {
      ok: false,
      message: `repository checkout is ${checkedOut ?? 'unreadable'}, not the pinned head ${headSha}; no command result is stamped.`
    }
  }
  const commands = await repositoryCommands(repoPath)
  const results: MiotsuObjectiveObservedTest[] = []
  for (const command of commands) {
    try {
      const result = await runProcess(
        {
          program: command.command,
          args: [...command.args],
          cwd: repoPath,
          timeoutMs: CHECK_TIMEOUT_MS,
          maxOutputBytes: 4 * 1024 * 1024,
          env: { ...process.env, CI: process.env.CI ?? '1' }
        },
        'tail'
      )
      results.push({
        command: command.name,
        status: result.code === 0 && !result.timedOut ? 'passed' : 'failed',
        ...(result.code === null ? {} : { exitCode: result.code }),
        headSha,
        output: bounded(`${result.stdout}${result.stderr}`)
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
  return { ok: true, tests: results }
}

async function repositoryCommands(repoPath: string): Promise<RepositoryCommand[]> {
  if (!(await fileExists(join(repoPath, 'package.json')))) {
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
  const packageManager = (await fileExists(join(repoPath, 'pnpm-lock.yaml')))
    ? 'pnpm'
    : (await fileExists(join(repoPath, 'yarn.lock')))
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

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
