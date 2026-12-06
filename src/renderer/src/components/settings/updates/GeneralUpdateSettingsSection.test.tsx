// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store'
import { GeneralUpdateSettingsSection } from './GeneralUpdateSettingsSection'

vi.mock('../../../../../shared/updater/application-updates-capability', () => ({
  APPLICATION_UPDATES_CONFIGURED: false
}))
vi.mock('./GeneralRemoteServerUpdates', () => ({ GeneralRemoteServerUpdates: () => null }))
vi.mock('../appearance/app-icon-urls', () => ({ getBuiltInAppIconUrl: () => '/kairo-icon.png' }))

describe('GeneralUpdateSettingsSection without configured updates', () => {
  beforeEach(() => {
    useAppStore.setState({
      settings: getDefaultSettings('/synthetic'),
      updateStatus: { state: 'idle' },
      remoteServerUpdates: new Map(),
      retainedUpdateTarget: null
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        app: { getLinuxPackageType: async () => 'non-root' },
        updater: { getVersion: async () => '0.2.0' }
      }
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('shows the manual AppImage copy, icon and version with no update action', async () => {
    const { container } = render(<GeneralUpdateSettingsSection />)

    await waitFor(() => expect(screen.getByText('Kairo 0.2.0')).toBeTruthy())
    expect(
      screen.getByText(
        'This build does not check for updates. Download a newer Kairo AppImage from the release page and replace this one.'
      )
    ).toBeTruthy()
    expect(
      screen.getByText(
        'Updates are installed by downloading the AppImage from the release page; this build does not check for them.'
      )
    ).toBeTruthy()
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/kairo-icon.png')
    expect(screen.queryByRole('button', { name: /Check for updates/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Download update/i })).toBeNull()
  })
})
