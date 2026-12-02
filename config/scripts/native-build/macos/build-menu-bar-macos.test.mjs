import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { menuBarBundleId, menuBarInfoPlist } from './build-menu-bar-macos.mjs'

const root = path.resolve(import.meta.dirname, '../../../..')
const identity = JSON.parse(
  readFileSync(path.join(root, 'src/shared/app-lifecycle/identity/product-identity.json'), 'utf8')
)

describe('packaged macOS menu bar helper identity', () => {
  it('derives the helper bundle id and display name from the Kairo parent identity', () => {
    const plist = menuBarInfoPlist({
      productName: identity.productName,
      bundleId: menuBarBundleId(identity),
      version: '1.4.214'
    })

    expect(plist).toContain(`<string>${identity.applicationId}.menu-bar</string>`)
    expect(plist).toContain('<string>Kairo Menu Bar</string>')
    expect(plist).not.toContain('com.stablyai.orca')
    expect(plist).not.toContain('Orca Menu Bar')
  })
})
