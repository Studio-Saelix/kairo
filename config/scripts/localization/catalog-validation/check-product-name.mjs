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
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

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
  for (const line of text.split('\n')) {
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
  return [...baseline.keys()]
    .filter((id) => current.get(id)?.hash !== baseline.get(id))
    .sort()
}

/** Rows in the working baseline that a prior baseline did not already allow. */
export function findBaselineGrowth(baseline, priorBaseline) {
  if (!priorBaseline) {
    return []
  }
  return [...baseline.keys()]
    .filter((id) => priorBaseline.get(id) !== baseline.get(id))
    .sort()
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

/** `git show <rev>:<baseline>`, or null when that revision predates the baseline. */
function baselineAt(root, rev) {
  try {
    return execFileSync('git', ['-C', root, 'show', `${rev}:${BASELINE_PATH}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    return null
  }
}

/** The pull_request base or push `before` commit, which CI fetches with the change. */
function githubBaseRevision() {
  const eventPath = process.env.GITHUB_EVENT_PATH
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

/** The baseline at the change's base, else the branch point with origin/main, else HEAD. */
export function readPriorBaseline(root) {
  const candidates = []
  if (process.env.PRODUCT_NAME_BASELINE_REF) {
    candidates.push({ ref: process.env.PRODUCT_NAME_BASELINE_REF, merge: false })
  }
  const eventBase = githubBaseRevision()
  if (eventBase) {
    candidates.push({ ref: eventBase, merge: false })
  }
  candidates.push({ ref: 'origin/main', merge: true }, { ref: 'HEAD', merge: true })

  for (const { ref, merge } of candidates) {
    let base = ref
    if (merge) {
      try {
        base =
          execFileSync('git', ['-C', root, 'merge-base', 'HEAD', ref], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim() || ref
      } catch {
        continue
      }
    }
    const text = baselineAt(root, base)
    if (text !== null) {
      return text
    }
  }
  return null
}

export function main(root, argv) {
  const prune = argv.includes('--prune')
  const valuesByCatalog = readCatalogs(root)
  const baselineFile = path.join(root, BASELINE_PATH)
  const priorText = readPriorBaseline(root)
  const priorBaseline = priorText === null ? null : parseBaseline(priorText)

  if (prune) {
    const baseline = parseBaseline(readFileSync(baselineFile, 'utf8'))
    const kept = pruneBaseline(valuesByCatalog, baseline, ALLOWED_REFERENCE_VALUES)
    writeFileSync(baselineFile, formatBaseline(kept))
    console.log(`Pruned ${BASELINE_PATH}: ${baseline.size} entries -> ${kept.size}.`)
    return 0
  }

  const baseline = parseBaseline(readFileSync(baselineFile, 'utf8'))
  const problems = findProductNameProblems(valuesByCatalog, baseline, ALLOWED_REFERENCE_VALUES)
  const stale = findStaleBaselineEntries(valuesByCatalog, baseline)
  const growth = findBaselineGrowth(baseline, priorBaseline)
  let exitCode = 0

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
