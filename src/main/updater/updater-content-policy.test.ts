import { beforeEach, expect, it, vi } from 'vitest'

const netFetch = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ net: { fetch: netFetch } }))

import { fetchNudge } from './nudges/nudge-campaign'
import { fetchChangelog } from './releases/updater-changelog'

const CHANGELOG_PAGE = 'https://github.com/Studio-Saelix/kairo/releases'
const ENTRY = {
  version: '1.1.0',
  title: 'Faster terminals',
  description: 'A new terminal renderer.',
  mediaUrl: 'https://raw.githubusercontent.com/Studio-Saelix/kairo/main/content-feeds/demo.gif',
  releaseNotesUrl: 'https://github.com/Studio-Saelix/kairo/releases/tag/v1.1.0'
}

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

beforeEach(() => {
  netFetch.mockReset()
})

it('does not fetch the unsigned rollout or nudge feed', async () => {
  await expect(fetchNudge()).resolves.toBeNull()
  expect(netFetch).not.toHaveBeenCalled()
})

it('reads the tracked Kairo changelog as text without media or an outside link', async () => {
  netFetch.mockResolvedValueOnce(respond([ENTRY]))
  await expect(fetchChangelog('1.1.0', '1.0.0')).resolves.toEqual({
    release: {
      title: 'Faster terminals',
      description: 'A new terminal renderer.',
      releaseNotesUrl: 'https://github.com/Studio-Saelix/kairo/releases/tag/v1.1.0'
    },
    releasesBehind: null
  })
  expect(netFetch).toHaveBeenCalledWith(
    'https://raw.githubusercontent.com/Studio-Saelix/kairo/main/src/shared/content-feeds/changelog.json',
    expect.anything()
  )

  netFetch.mockResolvedValueOnce(
    respond([{ ...ENTRY, releaseNotesUrl: 'https://orca.dev/changelog' }])
  )
  await expect(fetchChangelog('1.1.0', '1.0.0')).resolves.toBeNull()
})

it('pins a repository link that is not this version release page to the changelog', async () => {
  netFetch.mockResolvedValueOnce(
    respond([
      {
        ...ENTRY,
        releaseNotesUrl: 'https://github.com/Studio-Saelix/kairo/releases/download/v1.1.0/app.exe'
      }
    ])
  )
  await expect(fetchChangelog('1.1.0', '1.0.0')).resolves.toMatchObject({
    release: { releaseNotesUrl: CHANGELOG_PAGE }
  })
})

it('shows release notes even when the entry has no media', async () => {
  const { mediaUrl: _, ...textEntry } = ENTRY
  netFetch.mockResolvedValueOnce(respond([textEntry]))
  await expect(fetchChangelog('1.1.0', '1.0.0')).resolves.toMatchObject({
    release: { title: 'Faster terminals' }
  })
})

it('rejects a malformed changelog without throwing', async () => {
  netFetch.mockResolvedValueOnce(respond({ release: ENTRY }))
  await expect(fetchChangelog('1.1.0', '1.0.0')).resolves.toBeNull()
})
