import { expect, it } from 'vitest'
import { parseKairoReleaseTags } from './kairo-release-tags.mjs'

it('selects only annotated Kairo stable tags', () => {
  const refs = [
    'refs/tags/v1.4.286\ttag\tOrca 1.4.286',
    'refs/tags/v1.5.0\ttag\tOrca 1.5.0',
    'refs/tags/v0.1.0\ttag\tKairo release 0.1.0',
    'refs/tags/v0.1.1-rc.1\ttag\tKairo release 0.1.1-rc.1',
    'refs/tags/v0.1.1\ttag\tKairo release 0.1.1'
  ].join('\n')
  expect(parseKairoReleaseTags(refs)).toEqual(['v0.1.0', 'v0.1.1'])
})

it('rejects lightweight tags even when their commit subject matches', () => {
  const refs = [
    'refs/tags/v1.4.214\tcommit\tfix: terminal resize',
    'refs/tags/v0.1.0\tcommit\tKairo release 0.1.0'
  ].join('\n')
  expect(parseKairoReleaseTags(refs)).toEqual([])
})

it('keeps an annotated tag when a branch has the same name', () => {
  const refs = [
    'refs/heads/v0.1.0\tcommit\tKairo release 0.1.0',
    'refs/tags/v0.1.0\ttag\tKairo release 0.1.0'
  ].join('\n')
  expect(parseKairoReleaseTags(refs)).toEqual(['v0.1.0'])
})
