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

export const VISUAL_PROOF_ERROR =
  'Visual Proof must attach a screenshot or video, or say "No visual proof" with a one-line reason. A description of an image is not proof.'

const VISUAL_PROOF_PATTERNS = [
  /!\[[^\]]*\]\(\s*<?(?:https?:\/\/|\/|\.{1,2}\/)[^)\s>]+/,
  /<img\b[^>]*\bsrc\s*=\s*["']?(?:https?:\/\/|\/|data:image\/)/i,
  /https?:\/\/(?:www\.)?github\.com\/user-attachments\/[^\s)>\]]+/i,
  /https?:\/\/user-images\.githubusercontent\.com\/[^\s)>\]]+/i,
  /^[ \t]*No visual proof\b/im
]

const MEDIA_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp4', '.webm', '.mov']

function* parsedUrls(text) {
  for (const token of text.split(/\s+/)) {
    const lower = token.toLowerCase()
    const httpsAt = lower.indexOf('https://')
    const httpAt = lower.indexOf('http://')
    const at = httpsAt === -1 ? httpAt : httpAt === -1 ? httpsAt : Math.min(httpsAt, httpAt)
    if (at === -1) {
      continue
    }
    const candidate = token.slice(at).replace(/[)>"'\],.;!?}]+$/, '')
    try {
      yield new URL(candidate)
    } catch {
      // Not a complete URL.
    }
  }
}

function hasMediaUrl(text) {
  for (const url of parsedUrls(text)) {
    const path = url.pathname.toLowerCase()
    if (MEDIA_EXTENSIONS.some((extension) => path.endsWith(extension))) {
      return true
    }
  }
  return false
}

function hasVideoLink(text) {
  for (const url of parsedUrls(text)) {
    const host = url.hostname.toLowerCase()
    const path = url.pathname
    if (host === 'youtube.com' || host === 'www.youtube.com') {
      if (path === '/watch' && (url.searchParams.get('v') ?? '') !== '') {
        return true
      }
      if (path.startsWith('/shorts/') && path.length > '/shorts/'.length) {
        return true
      }
    }
    if (host === 'youtu.be' && path.length > 1) {
      return true
    }
    if (host === 'loom.com' || host === 'www.loom.com') {
      if (
        (path.startsWith('/share/') || path.startsWith('/embed/')) &&
        path.length > '/share/'.length
      ) {
        return true
      }
    }
    if (host === 'vimeo.com' || host === 'www.vimeo.com') {
      if (/^\/\d+\/?$/.test(path)) {
        return true
      }
    }
  }
  return false
}

function stripHtmlComments(text) {
  const open = '<!--'
  const close = '-->'
  let stripped = ''
  let index = 0
  for (;;) {
    const openAt = text.indexOf(open, index)
    if (openAt === -1) {
      return stripped + text.slice(index)
    }
    stripped += text.slice(index, openAt)
    const closeAt = text.indexOf(close, openAt + open.length)
    if (closeAt === -1) {
      return stripped
    }
    index = closeAt + close.length
  }
}

function visualProofSection(lines) {
  const start = lines.findIndex((line) => line.trimEnd() === '## Visual Proof')
  if (start === -1) {
    return ''
  }
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n')
}

function hasVisualProof(body) {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const section = stripHtmlComments(visualProofSection(lines))
  return (
    VISUAL_PROOF_PATTERNS.some((pattern) => pattern.test(section)) ||
    hasMediaUrl(section) ||
    hasVideoLink(section)
  )
}

export function checkPullRequestBody(body) {
  const normalizedBody = (body ?? '').replace(/\r\n?/g, '\n')
  const positions = new Map()
  for (const [index, line] of normalizedBody.split('\n').entries()) {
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
  const visualProof = hasVisualProof(normalizedBody)
  return {
    ok: missing.length === 0 && outOfOrder.length === 0 && visualProof,
    missing,
    outOfOrder,
    visualProof
  }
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
  if (problems.length > 0) {
    console.log(
      `::error::PR body headings are ${problems.join('; ')}. Copy .github/pull_request_template.md and keep its nine headings in order.`
    )
  }
  if (!result.visualProof) {
    console.log(VISUAL_PROOF_ERROR)
  }
  process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
