import { describe, expect, it } from 'vitest'
import {
  findBaselineGrowth,
  findProductNameProblems,
  findStaleBaselineEntries,
  formatBaseline,
  hashValue,
  parseBaseline,
  pruneBaseline
} from './check-product-name.mjs'

const upstreamValue = 'Upstream Orca guide'
const knownValue = 'Moved {{name}} to Orca'
const desktop = {
  name: 'desktop',
  entries: new Map([
    ['known.key', knownValue],
    ['fixed.key', 'Moved {{name}} to Kairo'],
    ['upstream.key', upstreamValue]
  ])
}
const values = [desktop]
const allowed = new Map([['desktop:upstream.key', upstreamValue]])
const baseline = new Map([['desktop:known.key', hashValue(knownValue)]])

describe('product name check', () => {
  it('allows known debt and the exact upstream reference', () => {
    expect(findProductNameProblems(values, baseline, allowed)).toEqual([])
  })

  it('fails a new value and a reworded baselined value', () => {
    const changed = {
      name: 'desktop',
      entries: new Map([
        ['known.key', 'Moved {{name}} to Orca now'],
        ['new.key', 'Open Orca']
      ])
    }

    expect(findProductNameProblems([changed], baseline, allowed)).toEqual([
      {
        id: 'desktop:known.key',
        catalog: 'desktop',
        key: 'known.key',
        value: 'Moved {{name}} to Orca now',
        known: true
      },
      {
        id: 'desktop:new.key',
        catalog: 'desktop',
        key: 'new.key',
        value: 'Open Orca',
        known: false
      }
    ])
  })

  it('fails an allowlisted key whose value changed to a new Orca sentence', () => {
    const changed = {
      name: 'desktop',
      entries: new Map([['upstream.key', 'Upstream Orca guide (new)']])
    }

    expect(findProductNameProblems([changed], baseline, allowed)).toEqual([
      {
        id: 'desktop:upstream.key',
        catalog: 'desktop',
        key: 'upstream.key',
        value: 'Upstream Orca guide (new)',
        known: false
      }
    ])
  })

  it('does not match identifiers such as orca-plugin.json', () => {
    const entries = { name: 'desktop', entries: new Map([['file.key', 'Edit orca-plugin.json']]) }
    expect(findProductNameProblems([entries], baseline, allowed)).toEqual([])
  })
})

describe('product name baseline ratchet', () => {
  it('marks baseline rows that no longer match current copy as stale', () => {
    expect(findStaleBaselineEntries([desktop], baseline)).toEqual([])
    expect(findStaleBaselineEntries([{ name: 'desktop', entries: new Map() }], baseline)).toEqual([
      'desktop:known.key'
    ])
  })

  it('reports rows a prior baseline did not allow', () => {
    const working = new Map([
      ['desktop:known.key', hashValue(knownValue)],
      ['desktop:new.key', hashValue('Open Orca')]
    ])

    expect(findBaselineGrowth(working, baseline)).toEqual(['desktop:new.key'])
    expect(findBaselineGrowth(working, null)).toEqual([])
  })

  it('parses and formats only hash-matching entries when pruning', () => {
    const text = `# header\n\n${formatBaseline(baseline)}`
    expect(parseBaseline(text)).toEqual(baseline)
    expect(pruneBaseline(values, baseline, allowed)).toEqual(baseline)
  })
})
