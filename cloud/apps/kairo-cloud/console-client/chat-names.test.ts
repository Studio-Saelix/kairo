import { describe, expect, it } from 'vitest'
import { chatNames } from './chat-names.js'
import type { ConsoleData, Host, WorkEntry } from './console-data.js'

const work = (id: string, more: Partial<WorkEntry> = {}): WorkEntry => ({
  kind: 'item',
  machineId: 'm',
  botId: 'ada',
  id,
  cause: { kind: 'bot', id: 'ada' },
  title: `Work ${id}`,
  state: 'working',
  createdAt: 1,
  changedAt: 1,
  reportedAt: new Date(1).toISOString(),
  question: null,
  ...more
})
const pr = (repo: string, number: number) => ({
  ref: `studio/${repo}#${number}`,
  url: `https://github.com/studio/${repo}/pull/${number}`
})
const host = (machineId: string, online: boolean): Host => ({
  machineId,
  name: machineId,
  platform: null,
  lastSeenAt: null,
  revokedAt: null,
  hostName: null,
  ownerName: null,
  runtime: null,
  orcaVersion: null,
  helloReceivedAt: null,
  lastPollAt: null,
  lastHeardAt: null,
  online,
  runsWork: true
})
const unread = { body: null, readAt: null, failed: false }
const finder = (records: WorkEntry[], hosts: Host[] = []) => {
  const data: ConsoleData = {
    work: { ...unread, body: { records, hosts: [], limit: 1 } },
    hosts: { ...unread, body: { hosts, limit: 1 } },
    actions: unread,
    bots: unread,
    github: unread,
    deliveries: unread,
    artifacts: unread,
    audit: unread,
    readiness: unread
  }
  return chatNames(data, { machineId: 'm', id: 'ada' })
}
const named = (found: ReturnType<typeof finder>, text: string): string[] =>
  found
    .inText(text)
    .flatMap((part) => (typeof part === 'string' ? [] : [`${part.entity.kind}:${part.name}`]))

describe('chatNames', () => {
  it('marks work, its issue and its pull request, and leaves every word in place', () => {
    const found = finder([
      work('a', {
        title: 'Restore from a backup',
        issue: { key: 'SEN-7' },
        pullRequests: [pr('app', 41)]
      })
    ])
    const text = 'Restore from a backup (SEN-7) is in studio/app#41, or PR 41.'
    expect(named(found, text)).toEqual([
      'work:Restore from a backup',
      'issue:SEN-7',
      'pull-request:studio/app#41'
    ])
    expect(
      found
        .inText(text)
        .map((part) => (typeof part === 'string' ? part : part.name))
        .join('')
    ).toBe(text)
  })

  it.each(['#41', 'PR #41', 'PR 41', 'pull request 41', 'Pull request #41', pr('app', 41).url])(
    'knows a pull request written as %s',
    (name) => {
      const found = finder([work('a', { pullRequests: [pr('app', 41)] })])
      expect(named(found, `I opened ${name}.`)).toEqual([`pull-request:${name}`])
    }
  )

  it('takes a bare number for the bot’s own pull request, and for none where two could be meant', () => {
    const other = work('b', { botId: 'bo', pullRequests: [pr('site', 41)] })
    const own = finder([other, work('a', { pullRequests: [pr('app', 41)] })])
    expect(own.inText('#41')).toEqual([
      {
        name: '#41',
        entity: { kind: 'pull-request', machineId: 'm', id: 'a', url: pr('app', 41).url }
      }
    ])
    expect(
      named(finder([other, work('c', { botId: 'bo', pullRequests: [pr('app', 41)] })]), '#41')
    ).toEqual([])
  })

  it('leaves longer words, other repositories, single words and reachable hosts alone', () => {
    const found = finder(
      [work('a', { title: 'Search', issue: { key: 'SEN-1' }, pullRequests: [pr('app', 4)] })],
      [host('build-box', true), host('runner-02', false)]
    )
    expect(named(found, 'Search SEN-12, XSEN-1, other/app#4, #41, PR 4.5 and build-box.')).toEqual(
      []
    )
    expect(named(found, 'It ran on runner-02.')).toEqual(['host:runner-02'])
  })

  it('marks the longest name, and each one once', () => {
    const found = finder([
      work('a', { title: 'Restore a host' }),
      work('b', { title: 'Restore a host from a backup' })
    ])
    const text =
      'Restore a host from a backup, then Restore a host from a backup, then Restore a host'
    expect(named(found, text)).toEqual(['work:Restore a host from a backup', 'work:Restore a host'])
  })

  it('opens an issue by its number too, unless a pull request could be meant', () => {
    const issue = (key: string) => ({ issue: { key, tool: { id: 'github', name: 'GitHub' } } })
    const one = finder([work('a', issue('studio/app#12'))])
    expect(named(one, 'Fixes #12, which is studio/app#12.')).toEqual(['issue:#12'])
    const two = finder([work('a', { ...issue('studio/app#12'), pullRequests: [pr('web', 12)] })])
    expect(named(two, 'Fixes #12.')).toEqual([])
    expect(named(two, 'Fixes studio/app#12.')).toEqual(['issue:studio/app#12'])
  })
})
