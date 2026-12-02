// Fails when an English catalog value gains "Orca" where the product is Kairo.
// Existing debt is held in a ratchet baseline so a sync cannot add more of it.

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const CATALOGS = [
  { name: 'desktop', path: 'src/renderer/src/i18n/locales/en.json' },
  { name: 'runtime', path: 'src/renderer/src/i18n/en-runtime-required.json' },
  { name: 'mobile', path: 'mobile/src/i18n/locales/en.json' }
]

// References that legitimately name upstream Orca rather than this product.
export const ALLOWED_REFERENCE_KEYS = new Set([
  'desktop:settings.terminal.windows.upstreamAdministratorDocumentation',
  'desktop:auto.components.settings.pluginError.installReservedIdentity',
  'mobile:settings.aboutScreen.website',
  'mobile:settings.aboutScreen.sourceCode',
  'mobile:settings.aboutScreen.socialProfile'
])

export const BASELINE_PATH = 'config/product-name-baseline.txt'

const BASELINE_HEADER = `# English catalog values that still say Orca outside ALLOWED_REFERENCE_KEYS.
# This is a RATCHET: the list may only SHRINK. Fix the copy, then prune with:
#   pnpm verify:product-name -- --prune
# <catalog>\\t<key>\\tsha256(value)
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

export function findProductNameProblems(valuesByCatalog, baseline, allowedKeys) {
  const problems = []
  for (const { name, entries } of valuesByCatalog) {
    for (const [key, value] of entries) {
      if (!value.includes('Orca')) {
        continue
      }
      const id = `${name}:${key}`
      if (allowedKeys.has(id)) {
        continue
      }
      if (baseline.get(id) === hashValue(value)) {
        continue
      }
      problems.push({ id, catalog: name, key, value, known: baseline.has(id) })
    }
  }
  return problems.sort((a, b) => a.id.localeCompare(b.id))
}

export function pruneBaseline(valuesByCatalog, baseline, allowedKeys) {
  const kept = new Map()
  for (const { name, entries } of valuesByCatalog) {
    for (const [key, value] of entries) {
      const id = `${name}:${key}`
      if (allowedKeys.has(id) || !value.includes('Orca')) {
        continue
      }
      if (baseline.get(id) === hashValue(value)) {
        kept.set(id, hashValue(value))
      }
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

function main(root, argv) {
  const prune = argv.includes('--prune')
  const valuesByCatalog = readCatalogs(root)
  const baselineFile = path.join(root, BASELINE_PATH)

  if (prune) {
    const baseline = parseBaseline(readFileSync(baselineFile, 'utf8'))
    const kept = pruneBaseline(valuesByCatalog, baseline, ALLOWED_REFERENCE_KEYS)
    writeFileSync(baselineFile, formatBaseline(kept))
    console.log(`Pruned ${BASELINE_PATH}: ${baseline.size} entries -> ${kept.size}.`)
    return 0
  }

  const baseline = parseBaseline(readFileSync(baselineFile, 'utf8'))
  const problems = findProductNameProblems(valuesByCatalog, baseline, ALLOWED_REFERENCE_KEYS)
  if (problems.length === 0) {
    return 0
  }
  for (const problem of problems) {
    const kind = problem.known ? 'changed' : 'new'
    console.error(`${problem.catalog}: ${problem.key} (${kind})\n  ${problem.value}`)
  }
  console.error(
    `\n${problems.length} English value(s) say Orca. Use Kairo, or add a real upstream reference to ALLOWED_REFERENCE_KEYS.`
  )
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.cwd(), process.argv.slice(2))
  } catch (error) {
    console.error(`verify:product-name: ${error.message ?? error}`)
    process.exitCode = 1
  }
}
