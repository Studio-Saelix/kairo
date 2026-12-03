import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import { KAIRO_CONTENT_FEED_SIGNING_KEYS } from './content-feed-signing-keyring'
import {
  KAIRO_NUDGE_FEED_SIGNATURE_URL,
  KAIRO_NUDGE_FEED_URL,
  KAIRO_SIGNED_CONTENT_FEED_BRANCH,
  isKairoContentFeedUrl
} from './kairo-content-feeds'

const REPO_ROOT = join(__dirname, '../../..')
const WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/sign-content-feed.yml')

type Step = {
  uses?: string
  run?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}
type Job = {
  if?: string
  needs?: string
  environment?: string
  permissions?: Record<string, string>
  steps?: Step[]
}
type Workflow = {
  on?: {
    push?: { branches?: string[]; paths?: string[] }
    workflow_dispatch?: unknown
    pull_request?: unknown
  }
  jobs?: Record<string, Job>
}

function readWorkflow(): { text: string; doc: Workflow } {
  const text = readFileSync(WORKFLOW_PATH, 'utf8')
  const doc: Workflow = parse(text)
  return { text, doc }
}

describe('content feed signing workflow', () => {
  it('runs only for a main push or a manual rerun, never a pull request', () => {
    const { doc } = readWorkflow()
    expect(doc.on?.pull_request).toBeUndefined()
    expect(doc.on?.push?.branches).toEqual(['main'])
    expect(doc.on?.push?.paths).toContain('src/shared/content-feeds/nudge.json')
    expect(doc.on?.push?.paths).toContain('.github/workflows/sign-content-feed.yml')
    expect(doc.on?.workflow_dispatch).toBeDefined()
  })

  it('signs in the protected environment with read-only contents and no install or package script', () => {
    const { doc, text } = readWorkflow()
    const sign = doc.jobs?.sign
    expect(sign?.environment).toBe('content-feed-signing')
    expect(sign?.permissions).toEqual({ contents: 'read' })
    expect(sign?.if).toContain("github.ref == 'refs/heads/main'")
    const signing = sign?.steps?.find((step) => step.env?.KAIRO_CONTENT_FEED_SIGNING_KEY)
    expect(signing?.env?.KAIRO_CONTENT_FEED_SIGNING_KEY).toBe(
      '${{ secrets.KAIRO_CONTENT_FEED_SIGNING_KEY }}'
    )
    expect(JSON.stringify(sign)).not.toMatch(/\b(?:pnpm|npm|yarn)\b/)
    expect(text).not.toContain('KAIRO_UPDATE_SIGNING_KEY')
    expect(text).not.toContain('pull_request')
  })

  it('publishes the verified pair to the content-feed branch and never to main', () => {
    const { doc } = readWorkflow()
    const publish = doc.jobs?.publish
    expect(publish?.permissions).toEqual({ contents: 'write' })
    expect(publish?.needs).toBe('sign')
    const push = publish?.steps?.find((step) => step.run?.includes('git push'))
    expect(push?.run).toContain(`refs/heads/${KAIRO_SIGNED_CONTENT_FEED_BRANCH}`)
    expect(push?.run).not.toContain('main')
  })

  it('checks out without persisted credentials and pins every action', () => {
    const { doc } = readWorkflow()
    const steps = [...(doc.jobs?.sign?.steps ?? []), ...(doc.jobs?.publish?.steps ?? [])]
    for (const step of steps) {
      if (step.uses) {
        expect(step.uses).toMatch(/@v\d+$/)
      }
      if (step.uses?.startsWith('actions/checkout')) {
        expect(step.with?.['persist-credentials']).toBe(false)
      }
    }
  })

  it('points the client at the published branch and trusts only the dedicated feed key', () => {
    expect(KAIRO_NUDGE_FEED_URL).toContain(`/${KAIRO_SIGNED_CONTENT_FEED_BRANCH}/`)
    expect(KAIRO_NUDGE_FEED_SIGNATURE_URL).toContain(`/${KAIRO_SIGNED_CONTENT_FEED_BRANCH}/`)
    expect(isKairoContentFeedUrl(KAIRO_NUDGE_FEED_URL)).toBe(true)
    expect(isKairoContentFeedUrl(KAIRO_NUDGE_FEED_SIGNATURE_URL)).toBe(true)
    expect(KAIRO_CONTENT_FEED_SIGNING_KEYS).toEqual([
      {
        kid: 'kairo-feed-1',
        publicKeyBase64: 'ppMjFIgmSfUh0JbRILHV0QGfwNzgN/48zX9mDUtWAh8=',
        status: 'current'
      }
    ])
  })
})
