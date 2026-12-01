import { describe, expect, it } from 'vitest'
import {
  filterAvailableTaskProviders,
  isTaskProvider,
  normalizeTaskProviderSettings,
  normalizeVisibleTaskProviders
} from './task-providers'

describe('Miotsu task provider availability', () => {
  it('hides Miotsu when the host reports no Miotsu connection', () => {
    expect(
      filterAvailableTaskProviders(['github', 'miotsu'], {
        gitlabInstalled: false,
        linearConnected: false
      })
    ).toEqual(['github'])
  })

  it('shows Miotsu when the host reports a connection', () => {
    expect(
      filterAvailableTaskProviders(['github', 'miotsu'], {
        gitlabInstalled: false,
        linearConnected: false,
        miotsuConnected: true
      })
    ).toEqual(['github', 'miotsu'])
  })

  it('lets an older build drop an unknown stored provider instead of failing to load', () => {
    expect(normalizeVisibleTaskProviders(['miotsu-future', 'github'])).toEqual(['github'])
    expect(isTaskProvider('miotsu-future')).toBe(false)
  })

  it('keeps Miotsu as a valid stored provider in this build', () => {
    expect(
      normalizeTaskProviderSettings({
        visibleTaskProviders: ['miotsu', 'github'],
        defaultTaskSource: 'miotsu'
      })
    ).toEqual({ visibleTaskProviders: ['miotsu', 'github'], defaultTaskSource: 'miotsu' })
  })
})
