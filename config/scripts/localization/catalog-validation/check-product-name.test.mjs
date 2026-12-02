import { describe, expect, it } from 'vitest'
import {
  findProductNameProblems,
  formatBaseline,
  hashValue,
  parseBaseline,
  pruneBaseline
} from './check-product-name.mjs'

const desktop = {
  name: 'desktop',
  entries: new Map([
    ['known.key', 'Moved {{name}} to Orca'],
    ['fixed.key', 'Moved {{name}} to Kairo'],
    ['upstream.key', 'Upstream Orca guide']
  ])
}
const values = [desktop]
const allowed = new Set(['desktop:upstream.key'])
const baseline = new Map([['desktop:known.key', hashValue('Moved {{name}} to Orca')]])

describe('product name check', () => {
  it('allows known debt and explicit upstream references', () => {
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

  it('does not match identifiers such as orca-plugin.json', () => {
    const entries = { name: 'desktop', entries: new Map([['file.key', 'Edit orca-plugin.json']]) }
    expect(findProductNameProblems([entries], baseline, allowed)).toEqual([])
  })
})

describe('product name baseline', () => {
  it('parses and formats only hash-matching entries when pruning', () => {
    const text = `# header\n\n${formatBaseline(baseline)}`
    expect(parseBaseline(text)).toEqual(baseline)
    expect(
      pruneBaseline(
        [
          {
            name: 'desktop',
            entries: new Map([
              ['known.key', 'Moved {{name}} to Orca'],
              ['fixed.key', 'Moved {{name}} to Kairo'],
              ['upstream.key', 'Upstream Orca guide']
            ])
          }
        ],
        baseline,
        allowed
      )
    ).toEqual(baseline)
  })
})
