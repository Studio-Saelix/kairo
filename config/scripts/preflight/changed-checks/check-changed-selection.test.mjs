import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { planChangedChecks } from './check-changed-selection.mjs'

it('selects the shared localization check for a mobile English catalog edit', () => {
  const root = join(import.meta.dirname, '..', '..', '..', '..')
  const plan = planChangedChecks(['mobile/src/i18n/locales/en.json'], {
    scriptsDir: join(root, 'config', 'scripts'),
    listDirectory: (dir) => readdirSync(join(root, dir))
  })

  expect(plan.checks.map((check) => check.name)).toContain('localization catalogs')
})
