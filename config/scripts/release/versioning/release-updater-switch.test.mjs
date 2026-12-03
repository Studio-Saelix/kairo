import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { expect, it } from 'vitest'

it('ships release builds with signed self update off', () => {
  const workflow = parse(readFileSync('.github/workflows/release-linux.yml', 'utf8'))
  expect(workflow.env.KAIRO_UPDATES_ENABLED).toBe('0')
  const build = workflow.jobs['build-linux'].steps.find(
    (step) => step.name === 'Build release inputs'
  )
  expect(build?.env?.KAIRO_UPDATES_ENABLED).toBeUndefined()
})
