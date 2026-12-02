import { expect, it } from 'vitest'
import { parseKairoReleaseTags } from './kairo-release-tags.mjs'

it('selects only annotated Kairo stable tags', () => {
  const refs = [
    'v1.4.286\tOrca 1.4.286',
    'v1.5.0\tOrca 1.5.0',
    'v0.1.0\tKairo release 0.1.0',
    'v0.1.1-rc.1\tKairo release 0.1.1-rc.1',
    'v0.1.1\tKairo release 0.1.1'
  ].join('\n')
  expect(parseKairoReleaseTags(refs)).toEqual(['v0.1.0', 'v0.1.1'])
})

it('ignores lightweight tags and inherited upstream tags', () => {
  const refs = ['v1.4.214\tfix: terminal resize', 'v0.1.0\tMerge pull request'].join('\n')
  expect(parseKairoReleaseTags(refs)).toEqual([])
})
