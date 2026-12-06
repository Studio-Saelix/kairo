import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const REQUIRED_HEADINGS = [
  'ELI5',
  'What Changed',
  'Why',
  'Linked Issue',
  'Visual Proof',
  'Testing',
  'Performance',
  'Risk',
  'Checklist'
]

export function checkPullRequestBody(body) {
  const positions = new Map()
  for (const [index, line] of (body ?? '').replace(/\r\n?/g, '\n').split('\n').entries()) {
    const heading = /^## (.+?)[ \t]*$/.exec(line)
    if (heading && REQUIRED_HEADINGS.includes(heading[1]) && !positions.has(heading[1])) {
      positions.set(heading[1], index)
    }
  }

  const missing = REQUIRED_HEADINGS.filter((heading) => !positions.has(heading))
  const outOfOrder = []
  let lastPosition = -1
  for (const heading of REQUIRED_HEADINGS) {
    const position = positions.get(heading)
    if (position === undefined) {
      continue
    }
    if (position < lastPosition) {
      outOfOrder.push(heading)
    } else {
      lastPosition = position
    }
  }
  return { ok: missing.length === 0 && outOfOrder.length === 0, missing, outOfOrder }
}

function main() {
  const body = process.argv[2] ? readFileSync(process.argv[2], 'utf8') : (process.env.PR_BODY ?? '')
  const result = checkPullRequestBody(body)
  if (result.ok) {
    console.log('PR body has all nine required headings in order.')
    return
  }
  const problems = []
  if (result.missing.length > 0) {
    problems.push(`missing: ${result.missing.join(', ')}`)
  }
  if (result.outOfOrder.length > 0) {
    problems.push(`out of order: ${result.outOfOrder.join(', ')}`)
  }
  console.log(
    `::error::PR body headings are ${problems.join('; ')}. Copy .github/pull_request_template.md and keep its nine headings in order.`
  )
  process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
