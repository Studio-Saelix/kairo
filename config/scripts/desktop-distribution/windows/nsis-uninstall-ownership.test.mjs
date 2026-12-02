import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const hooks = readFileSync(
  path.resolve(import.meta.dirname, '../../../nsis/orca-installer-hooks.nsh'),
  'utf8'
)

describe('Windows uninstaller daemon-host cleanup', () => {
  it('removes only Kairo folders, inside the last-install guard', () => {
    expect(hooks).not.toMatch(/LOCALAPPDATA\\Orca\\daemon-host/)
    const removes = hooks.match(/RMDir \/r "\$LOCALAPPDATA\\\$\{PRODUCT_NAME\}\\daemon-host/g)
    expect(removes).toHaveLength(2)
    const guard = hooks.indexOf('${if} $1 == "none"')
    const firstRemove = hooks.indexOf('RMDir /r "$LOCALAPPDATA\\${PRODUCT_NAME}\\daemon-host"')
    expect(guard).toBeGreaterThan(-1)
    expect(firstRemove).toBeGreaterThan(guard)
  })
})
