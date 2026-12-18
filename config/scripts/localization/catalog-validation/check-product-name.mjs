// Fails when an English catalog value gains "Orca" where the product is Kairo.
// Existing debt is held in a ratchet baseline so a sync cannot add more of it.
//
// Scope: only the three English catalogs in CATALOGS, matching the exact,
// case-sensitive substring "Orca". Translations and other spellings are out of
// scope. The baseline is a ratchet that may only shrink: new or reworded debt
// fails, stale rows must be pruned, and a prior baseline (from origin/main or
// HEAD) must contain every row still present.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { resolvePullRequestDiffBase } from '../../git/pr-diff-base/git-pull-request-diff-base.mjs'

export const PRODUCT_NAME = 'Orca'

export const CATALOGS = [
  { name: 'desktop', path: 'src/renderer/src/i18n/locales/en.json' },
  { name: 'runtime', path: 'src/renderer/src/i18n/en-runtime-required.json' },
  { name: 'mobile', path: 'mobile/src/i18n/locales/en.json' }
]

// Upstream references that legitimately say Orca, pinned to their exact value.
export const ALLOWED_REFERENCE_VALUES = new Map([
  ['desktop:settings.terminal.windows.upstreamAdministratorDocumentation', 'Upstream Orca guide'],
  [
    'desktop:auto.components.settings.pluginError.installReservedIdentity',
    'This plugin uses a name reserved for the official Orca plugin catalog. For your own copy or fork, change "id" in orca-plugin.json so it doesn’t start with "orca-", and set "publisher" to your own name.'
  ],
  ['mobile:settings.aboutScreen.website', 'Orca website'],
  ['mobile:settings.aboutScreen.sourceCode', 'Orca source code'],
  ['mobile:settings.aboutScreen.socialProfile', 'Orca on X']
])

export const BASELINE_PATH = 'config/product-name-baseline.txt'

const BASELINE_HEADER = `# English catalog values that still say Orca outside ALLOWED_REFERENCE_VALUES.
# Scope: desktop/runtime/mobile English catalogs, exact case-sensitive "Orca".
# This is a RATCHET: the list may only SHRINK. Fix the copy, then prune with:
#   pnpm verify:product-name -- --prune
# <catalog>\t<key>\tsha256(value)
`

export function flattenCatalog(value, prefix = '', entries = new Map()) {
  if (typeof value === 'string') {
    entries.set(prefix, value)
    return entries
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return entries
  }
  for (const [key, child] of Object.entries(value)) {
    flattenCatalog(child, prefix ? `${prefix}.${key}` : key, entries)
  }
  return entries
}

export function hashValue(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function parseBaseline(text) {
  const entries = new Map()
  for (const rawLine of text.split('\n')) {
    // A Windows checkout may hand us CRLF; the hash must not keep the carriage return.
    const line = rawLine.replace(/\r$/, '')
    if (!line.trim() || line.startsWith('#')) {
      continue
    }
    const [catalog, key, hash] = line.split('\t')
    if (catalog && key && hash) {
      entries.set(`${catalog}:${key}`, hash)
    }
  }
  return entries
}

/** Every catalog value that still says the product name, as id -> hash. */
export function currentProductNameValues(valuesByCatalog) {
  const current = new Map()
  for (const { name, entries } of valuesByCatalog) {
    for (const [key, value] of entries) {
      if (value.includes(PRODUCT_NAME)) {
        current.set(`${name}:${key}`, { value, hash: hashValue(value) })
      }
    }
  }
  return current
}

export function findProductNameProblems(valuesByCatalog, baseline, allowedValues) {
  const problems = []
  for (const [id, { value, hash }] of currentProductNameValues(valuesByCatalog)) {
    if (allowedValues.get(id) === value) {
      continue
    }
    if (baseline.get(id) === hash) {
      continue
    }
    const [catalog, ...rest] = id.split(':')
    problems.push({
      id,
      catalog,
      key: rest.join(':'),
      value,
      known: baseline.has(id)
    })
  }
  return problems.sort((a, b) => a.id.localeCompare(b.id))
}

/** Baseline rows that no longer match a current Orca value, so the list can only shrink. */
export function findStaleBaselineEntries(valuesByCatalog, baseline) {
  const current = currentProductNameValues(valuesByCatalog)
  return [...baseline.keys()].filter((id) => current.get(id)?.hash !== baseline.get(id)).sort()
}

/** Rows in the working baseline that a prior baseline did not already allow. */
export function findBaselineGrowth(baseline, priorBaseline) {
  if (!priorBaseline) {
    return []
  }
  return [...baseline.keys()].filter((id) => priorBaseline.get(id) !== baseline.get(id)).sort()
}

export function pruneBaseline(valuesByCatalog, baseline, allowedValues) {
  const kept = new Map()
  for (const [id, { value, hash }] of currentProductNameValues(valuesByCatalog)) {
    if (allowedValues.get(id) === value) {
      continue
    }
    if (baseline.get(id) === hash) {
      kept.set(id, hash)
    }
  }
  return kept
}

export function formatBaseline(baseline) {
  const lines = [...baseline.keys()].sort().map((id) => {
    const [catalog, ...rest] = id.split(':')
    return `${catalog}\t${rest.join(':')}\t${baseline.get(id)}`
  })
  return `${BASELINE_HEADER}${lines.join('\n')}\n`
}

function readCatalogs(root) {
  return CATALOGS.map(({ name, path: relativePath }) => ({
    name,
    entries: flattenCatalog(JSON.parse(readFileSync(path.join(root, relativePath), 'utf8')))
  }))
}

/** The pull_request base or push `before` commit, which CI fetches with the change. */
function githubBaseRevision(env) {
  const eventPath = env.GITHUB_EVENT_PATH
  if (!eventPath) {
    return null
  }
  try {
    const event = JSON.parse(readFileSync(eventPath, 'utf8'))
    return event.pull_request?.base?.sha ?? event.before ?? null
  } catch {
    return null
  }
}

function resolveCommit(root, ref) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', '--verify', `${ref}^{commit}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    throw new Error(
      `cannot read prior baseline ref ${ref}; fetch it or set PRODUCT_NAME_BASELINE_REF`
    )
  }
}

/**
 * The baseline text at a commit, or null when that commit's tree has no baseline file.
 * A missing commit or blob throws: only a genuinely absent file is the bootstrap case.
 */
function baselineAt(root, commit) {
  let entry
  try {
    entry = execFileSync(
      'git',
      ['-C', root, 'ls-tree', '--name-only', '-z', commit, '--', BASELINE_PATH],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
  } catch {
    throw new Error(
      `cannot read the tree at ${commit}; fetch the commit or set PRODUCT_NAME_BASELINE_REF`
    )
  }
  if (!entry.trim()) {
    return null
  }
  try {
    return execFileSync('git', ['-C', root, 'show', `${commit}:${BASELINE_PATH}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    throw new Error(
      `cannot read ${BASELINE_PATH} at ${commit}; the blob is unreadable. Fetch it or set PRODUCT_NAME_BASELINE_REF`
    )
  }
}

function headParents(root) {
  try {
    const [, ...parents] = execFileSync(
      'git',
      ['-C', root, 'rev-list', '--parents', '-n', '1', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
      .trim()
      .split(/\s+/)
    return parents
  } catch {
    return []
  }
}

/** A pull request merge ref is the only commit whose first parent is the main side. */
export function isPullRequestMergeRef(root, env = process.env) {
  const onPullRequest =
    env.GITHUB_EVENT_NAME === 'pull_request' ||
    /^refs\/pull\/[^/]+\/merge$/.test(env.GITHUB_REF ?? '')
  return onPullRequest && headParents(root).length >= 2
}

function mergeBaseWithMain(root) {
  try {
    return execFileSync('git', ['-C', root, 'merge-base', 'HEAD', 'origin/main'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return null
  }
}

/**
 * The baseline at the change's base. A requested ref that cannot be read fails loudly; a readable
 * base with no baseline file is the bootstrap case the first landing needs.
 */
export function readPriorBaseline(root, env = process.env) {
  const explicit = env.PRODUCT_NAME_BASELINE_REF
  if (explicit) {
    return baselineAt(root, resolveCommit(root, explicit))
  }
  const eventBase = githubBaseRevision(env)
  if (eventBase) {
    const base = resolvePullRequestDiffBase(root, eventBase, env.GITHUB_EVENT_NAME ?? '')
    return baselineAt(root, resolveCommit(root, base))
  }
  if (isPullRequestMergeRef(root, env)) {
    return baselineAt(root, headParents(root)[0])
  }
  // A local merge's first parent is the branch, not main; only the branch point is trustworthy.
  const mergeBase = mergeBaseWithMain(root)
  if (mergeBase) {
    return baselineAt(root, mergeBase)
  }
  let mainCommit
  try {
    mainCommit = resolveCommit(root, 'origin/main')
  } catch {
    throw new Error(
      'no prior baseline ref; fetch origin/main, check out the pull request merge ref, or set PRODUCT_NAME_BASELINE_REF'
    )
  }
  return baselineAt(root, mainCommit)
}

const LOCALE_DIRECTORIES = ['src/renderer/src/i18n/locales', 'mobile/src/i18n/locales']
const UPSTREAM_CONTACT_ADDRESS = /[\w.+-]+@stably\.ai/i

// A translation must not send users to the upstream vendor's mailbox.
export function findUpstreamContactAddresses(root) {
  const found = []
  for (const directory of LOCALE_DIRECTORIES) {
    for (const name of readdirSync(path.join(root, directory)).filter((n) => n.endsWith('.json'))) {
      const text = readFileSync(path.join(root, directory, name), 'utf8')
      const match = text.match(UPSTREAM_CONTACT_ADDRESS)
      if (match) {
        found.push(`${directory}/${name}: ${match[0]}`)
      }
    }
  }
  return found
}

export function main(root, argv) {
  const prune = argv.includes('--prune')
  const valuesByCatalog = readCatalogs(root)
  const baselineFile = path.join(root, BASELINE_PATH)

  if (prune) {
    const baseline = parseBaseline(readFileSync(baselineFile, 'utf8'))
    const kept = pruneBaseline(valuesByCatalog, baseline, ALLOWED_REFERENCE_VALUES)
    writeFileSync(baselineFile, formatBaseline(kept))
    console.log(`Pruned ${BASELINE_PATH}: ${baseline.size} entries -> ${kept.size}.`)
    return 0
  }

  const priorText = readPriorBaseline(root)
  const priorBaseline = priorText === null ? null : parseBaseline(priorText)
  const baseline = parseBaseline(readFileSync(baselineFile, 'utf8'))
  const problems = findProductNameProblems(valuesByCatalog, baseline, ALLOWED_REFERENCE_VALUES)
  const stale = findStaleBaselineEntries(valuesByCatalog, baseline)
  const growth = findBaselineGrowth(baseline, priorBaseline)
  let exitCode = 0

  for (const address of findUpstreamContactAddresses(root)) {
    console.error(`Upstream contact address in a locale catalog: ${address}`)
    exitCode = 1
  }
  for (const problem of problems) {
    const kind = problem.known ? 'changed' : 'new'
    console.error(`${problem.catalog}: ${problem.key} (${kind})\n  ${problem.value}`)
    exitCode = 1
  }
  if (problems.length > 0) {
    console.error(
      `\n${problems.length} English value(s) say ${PRODUCT_NAME}. Use Kairo, or add a real upstream reference to ALLOWED_REFERENCE_VALUES.`
    )
  }
  for (const id of growth) {
    console.error(`Baseline grew: ${id}. The baseline may only shrink.`)
    exitCode = 1
  }
  for (const id of stale) {
    console.error(`Stale baseline entry: ${id}. Prune it with: pnpm verify:product-name -- --prune`)
    exitCode = 1
  }
  return exitCode
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.cwd(), process.argv.slice(2))
  } catch (error) {
    console.error(`verify:product-name: ${error.message ?? error}`)
    process.exitCode = 1
  }
}
