import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CONNECTOR_LIMITS } from '@orca-cloud/connector-contract'
import { normalizeGitHubEvent } from './github-webhook-payload.js'

const NOW = Date.parse('2026-11-30T20:00:00Z')
const SHA = 'a'.repeat(40)

const load = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >

const normalize = (name: string, event: string, payload = load(name)) => {
  const result = normalizeGitHubEvent(event, payload, NOW)
  if (result.kind !== 'event') {
    throw new Error(`${name} did not normalize: ${result.reason}`)
  }
  return result.event
}

const MAPPINGS: [string, string, string, string, string, string][] = [
  [
    'pr-opened-owner.json',
    'pull_request',
    'pr_opened',
    `70001:opened:${SHA}`,
    'saelix/kairo#7',
    '5001'
  ],
  [
    'pr-opened-stranger.json',
    'pull_request',
    'pr_opened',
    `70001:opened:${SHA}`,
    'saelix/kairo#7',
    '6001'
  ],
  [
    'pr-synchronize.json',
    'pull_request',
    'pr_pushed',
    `70001:synchronize:${'c'.repeat(40)}`,
    'saelix/kairo#7',
    '5001'
  ],
  [
    'pr-ready.json',
    'pull_request',
    'pr_ready',
    `70001:ready_for_review:${SHA}`,
    'saelix/kairo#7',
    '5001'
  ],
  [
    'pr-closed-merged.json',
    'pull_request',
    'pr_merged',
    `70001:closed:${SHA}`,
    'saelix/kairo#7',
    '5001'
  ],
  [
    'pr-closed-unmerged.json',
    'pull_request',
    'pr_closed',
    `70001:closed:${SHA}`,
    'saelix/kairo#7',
    '5001'
  ],
  [
    'review-changes-requested.json',
    'pull_request_review',
    'review',
    '70001:submitted:80001',
    'saelix/kairo#7',
    '5001'
  ],
  [
    'review-comment.json',
    'pull_request_review_comment',
    'review_comment',
    '70001:created:81001',
    'saelix/kairo#7',
    '5001'
  ],
  [
    'check-run-failure.json',
    'check_run',
    'ci_failed',
    `9001:completed:${SHA}`,
    `saelix/kairo@${SHA}`,
    '5001'
  ],
  [
    'check-suite-failure.json',
    'check_suite',
    'ci_failed',
    `9001:completed:${SHA}`,
    `saelix/kairo@${SHA}`,
    '5001'
  ],
  [
    'labeled.json',
    'pull_request',
    'labeled',
    `70001:labeled:ready-for-review:${SHA}`,
    'saelix/kairo#7',
    '5001'
  ],
  [
    'issue-comment.json',
    'issue_comment',
    'comment',
    '70001:created:84001',
    'saelix/kairo#7',
    '5001'
  ]
]

describe('GitHub webhook normalization', () => {
  for (const [name, githubEvent, kind, key, subject, actorId] of MAPPINGS) {
    it(`${name} becomes ${kind}`, () => {
      const event = normalize(name, githubEvent)
      expect(event.event).toBe(kind)
      expect(event.contentKey).toBe(key)
      expect(event.subject).toBe(subject)
      expect(event.in).toBe('saelix/kairo')
      expect(event.inRef).toBe('github:42:9001')
      expect(event.actorId).toBe(actorId)
    })
  }

  it('gives both check kinds one key for the same head sha', () => {
    expect(normalize('check-run-failure.json', 'check_run').contentKey).toBe(
      normalize('check-suite-failure.json', 'check_suite').contentKey
    )
  })

  it('names the check in a ci_failed text and keeps the label on labeled', () => {
    expect(normalize('check-run-failure.json', 'check_run').text).toBe('unit-tests')
    expect(normalize('check-suite-failure.json', 'check_suite').text).toBe('GitHub Actions')
    expect(normalize('labeled.json', 'pull_request').label).toBe('ready-for-review')
    expect(normalize('review-changes-requested.json', 'pull_request_review').text).toContain(
      'changes_requested'
    )
  })

  it('drops a successful check, an unhandled action and a payload without an installation', () => {
    const success = load('check-run-failure.json')
    ;(success.check_run as Record<string, unknown>).conclusion = 'success'
    expect(normalizeGitHubEvent('check_run', success, NOW)).toMatchObject({
      kind: 'unsupported',
      reason: 'conclusion'
    })
    expect(
      normalizeGitHubEvent(
        'pull_request',
        { ...load('pr-opened-owner.json'), action: 'assigned' },
        NOW
      )
    ).toMatchObject({ kind: 'unsupported', reason: 'action' })
    const noInstallation = load('pr-opened-owner.json')
    delete noInstallation.installation
    expect(normalizeGitHubEvent('pull_request', noInstallation, NOW)).toMatchObject({
      kind: 'unsupported',
      reason: 'shape'
    })
  })

  it('strips control and bidi characters and caps attacker text', () => {
    const payload = load('pr-opened-owner.json')
    ;(payload.pull_request as Record<string, unknown>).title =
      `bad\u202Etext\u0007 ${'x'.repeat(5000)}`
    const event = normalize('pr-opened-owner.json', 'pull_request', payload)
    // oxlint-disable-next-line no-control-regex -- control characters are exactly what this content check rejects.
    expect(event.text).not.toMatch(/[\u0000-\u001f\u202a-\u202e]/)
    expect(event.text?.length).toBe(CONNECTOR_LIMITS.maxTriggerTextLength)
  })

  it('keeps only https://github.com urls', () => {
    const payload = load('pr-opened-owner.json')
    ;(payload.pull_request as Record<string, unknown>).html_url = 'http://example.test/evil'
    expect(normalize('pr-opened-owner.json', 'pull_request', payload).url).toBeUndefined()
  })

  it('keys labeled events by label so two labels on one sha never fold', () => {
    const bug = load('labeled.json')
    ;(bug.label as Record<string, unknown>).name = 'bug'
    const p1 = load('labeled.json')
    ;(p1.label as Record<string, unknown>).name = 'p1'
    expect(normalize('labeled.json', 'pull_request', bug).contentKey).toBe(
      `70001:labeled:bug:${SHA}`
    )
    expect(normalize('labeled.json', 'pull_request', p1).contentKey).toBe(`70001:labeled:p1:${SHA}`)
  })

  it('uses the check PR for the conversation and falls back to the head sha', () => {
    const withPr = load('check-run-failure.json')
    ;(withPr.check_run as Record<string, unknown>).pull_requests = [{ number: 7 }]
    const pr = normalize('check-run-failure.json', 'check_run', withPr)
    expect(pr.subject).toBe('saelix/kairo#7')
    expect(pr.subjectRef).toBe('github:42:9001:7')

    const withoutPr = normalize('check-run-failure.json', 'check_run')
    expect(withoutPr.subject).toBe(`saelix/kairo@${SHA}`)
    expect(withoutPr.subjectRef).toBe(`github:42:9001:${SHA}`)
  })

  it('uses the event instant, not a later modification time', () => {
    const payload = load('pr-opened-owner.json')
    const pullRequest = payload.pull_request as Record<string, unknown>
    pullRequest.created_at = '2026-11-30T09:00:00Z'
    pullRequest.updated_at = '2026-11-30T19:00:00Z'
    expect(normalize('pr-opened-owner.json', 'pull_request', payload).occurredAt).toBe(
      Date.parse('2026-11-30T09:00:00Z')
    )

    pullRequest.created_at = '2026-12-01T00:00:00Z'
    expect(normalize('pr-opened-owner.json', 'pull_request', payload).occurredAt).toBe(NOW)
  })
})
