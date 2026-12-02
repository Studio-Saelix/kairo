import { expect, it } from 'vitest'
import { refuseOrcadHostDowngrade } from './orcad-host-version-admission'
import type { OrcadActivationRecord } from './orcad-activation-record'

function record(activeAppVersion: string): OrcadActivationRecord {
  return {
    schemaVersion: 1,
    active: 'server',
    previous: null,
    activatedAt: null,
    snapshot: null,
    activeAppVersion
  }
}

it('does not refuse a Kairo build because an inherited host recorded 1.4.x', () => {
  expect(refuseOrcadHostDowngrade(record('1.4.214'), 'server', '0.1.0')).toBeNull()
  expect(refuseOrcadHostDowngrade(record('1.4.286'), 'server', '0.1.0')).toBeNull()
})

it('still refuses a real downgrade inside the Kairo line', () => {
  expect(refuseOrcadHostDowngrade(record('0.1.1'), 'server', '0.1.0')).toBe('host-newer')
})
