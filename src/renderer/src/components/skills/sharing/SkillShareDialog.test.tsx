// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'
import type { SkillSharePreview } from '../../../../../shared/skills/sharing/skill-sharing-contract'
import { SkillShareDialog } from './SkillShareDialog'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const skill: DiscoveredSkill = {
  id: 'skill-1',
  name: 'demo-skill',
  description: 'A demo skill.',
  providers: [],
  sourceKind: 'home',
  sourceLabel: 'User',
  rootPath: '/tmp/skills',
  directoryPath: '/tmp/skills/demo-skill',
  skillFilePath: '/tmp/skills/demo-skill/SKILL.md',
  installed: true,
  updatedAt: null
}

const preview: SkillSharePreview = {
  preparationId: 'preparation-1',
  packageId: 'package-1',
  versionId: 'version-1',
  name: 'demo-skill',
  description: 'A demo skill.',
  packageDigest: 'a'.repeat(64),
  skillCount: 1,
  skills: [],
  archiveSha256: 'b'.repeat(64),
  fileCount: 1,
  totalBytes: 10,
  compressedBytes: 10,
  scriptPaths: [],
  executablePaths: [],
  expiresAt: new Date(Date.now() + 60_000).toISOString()
}

it('copies the server share URL verbatim instead of rebuilding it from the share id', async () => {
  const serverUrl = 'https://skills.kairo.example.test/s/srv_share_1'
  const writeClipboardText = vi.fn(async () => {})
  vi.stubGlobal('api', {
    skills: {
      listManagedInstalls: vi.fn(async () => ({ status: 'ok', value: [] })),
      prepareShare: vi.fn(async () => preview),
      releaseShare: vi.fn(async () => {}),
      publishShare: vi.fn(async () => ({
        status: 'ok',
        value: {
          version: {},
          share: { id: 'srv_share_1', url: serverUrl }
        }
      })),
      onShareProgress: vi.fn(() => () => {})
    },
    orcaProfiles: {
      authStatus: vi.fn(async () => ({ cloud: { displayName: 'Kairo' } }))
    },
    ui: { writeClipboardText }
  })

  render(<SkillShareDialog skills={[skill]} open onOpenChange={() => {}} />)

  fireEvent.click(await screen.findByText('Publish skill'))
  await screen.findByText(serverUrl)
  fireEvent.click(screen.getByText('Copy link'))

  await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith(serverUrl))
})
