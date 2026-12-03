import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  findBaselineGrowth,
  findProductNameProblems,
  findStaleBaselineEntries,
  formatBaseline,
  hashValue,
  parseBaseline,
  pruneBaseline,
  readPriorBaseline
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

  it('parses a CRLF checkout without changing a single hash', () => {
    const lf = formatBaseline(baseline)
    const parsed = parseBaseline(lf.replace(/\n/g, '\r\n'))
    expect(parsed).toEqual(parseBaseline(lf))
    expect(findStaleBaselineEntries(values, parsed)).toEqual([])
  })
})

describe('product name prior baseline', () => {
  function git(root, ...args) {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  }

  function createRepo() {
    const root = mkdtempSync(join(tmpdir(), 'product-name-prior-'))
    git(root, 'init', '--quiet')
    git(root, 'config', 'user.name', 'Test')
    git(root, 'config', 'user.email', 'test@example.com')
    writeFileSync(join(root, 'README.md'), 'base\n')
    git(root, 'add', 'README.md')
    git(root, 'commit', '--quiet', '-m', 'base')
    return root
  }

  function commitBaseline(root, text, message) {
    mkdirSync(join(root, 'config'), { recursive: true })
    writeFileSync(join(root, 'config', 'product-name-baseline.txt'), text)
    git(root, 'add', 'config/product-name-baseline.txt')
    git(root, 'commit', '--quiet', '-m', message)
    return git(root, 'rev-parse', 'HEAD')
  }

  it('fails loudly when the prior baseline blob is unreadable', () => {
    const root = createRepo()
    try {
      const baselineCommit = commitBaseline(root, '# header\n', 'baseline')
      const blob = git(root, 'rev-parse', `HEAD:config/product-name-baseline.txt`)
      rmSync(join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2)))

      expect(() => readPriorBaseline(root, { PRODUCT_NAME_BASELINE_REF: baselineCommit })).toThrow(
        /blob is unreadable/
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('compares a local merge with the branch point, not its first parent', () => {
    const root = createRepo()
    try {
      const forkPoint = git(root, 'rev-parse', 'HEAD')
      git(root, 'update-ref', 'refs/remotes/origin/main', forkPoint)
      git(root, 'checkout', '--quiet', '-b', 'feature')
      writeFileSync(join(root, 'feature.txt'), 'feature\n')
      git(root, 'add', 'feature.txt')
      git(root, 'commit', '--quiet', '-m', 'feature')

      git(root, 'checkout', '--quiet', '-b', 'mainline', forkPoint)
      const mainTip = commitBaseline(root, '# from main\n', 'baseline on main')
      git(root, 'update-ref', 'refs/remotes/origin/main', mainTip)
      git(root, 'checkout', '--quiet', 'feature')
      git(root, 'merge', '--quiet', '--no-ff', '-m', 'merge main', 'mainline')

      // The first parent has no baseline, but the branch point with main does.
      expect(readPriorBaseline(root, {})).toContain('# from main')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('uses the first parent only for a pull request merge ref', () => {
    const root = createRepo()
    try {
      const forkPoint = git(root, 'rev-parse', 'HEAD')
      git(root, 'update-ref', 'refs/remotes/origin/main', forkPoint)
      git(root, 'checkout', '--quiet', '-b', 'feature')
      const branchTip = commitBaseline(root, '# from branch\n', 'baseline on branch')

      git(root, 'checkout', '--quiet', '-b', 'mainline', forkPoint)
      const mainTip = commitBaseline(root, '# from main\n', 'baseline on main')
      git(root, 'update-ref', 'refs/remotes/origin/main', mainTip)
      // A merge commit whose tree stays on the branch side, as a pull request merge ref would.
      const mergeCommit = git(
        root,
        'commit-tree',
        `${branchTip}^{tree}`,
        '-p',
        branchTip,
        '-p',
        mainTip,
        '-m',
        'merge main'
      )
      git(root, 'update-ref', 'HEAD', mergeCommit)

      expect(readPriorBaseline(root, {})).toContain('# from main')
      expect(
        readPriorBaseline(root, {
          GITHUB_EVENT_NAME: 'pull_request',
          GITHUB_REF: 'refs/pull/65/merge'
        })
      ).toContain('# from branch')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('bootstraps when the branch point with main has no baseline', () => {
    const root = createRepo()
    try {
      const forkPoint = git(root, 'rev-parse', 'HEAD')
      git(root, 'update-ref', 'refs/remotes/origin/main', forkPoint)
      commitBaseline(root, '# first landing\n', 'baseline')

      expect(readPriorBaseline(root, {})).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails on an unreadable prior ref and allows a readable base without the file', () => {
    const root = mkdtempSync(join(tmpdir(), 'product-name-prior-'))
    try {
      git(root, 'init', '--quiet')
      git(root, 'config', 'user.name', 'Test')
      git(root, 'config', 'user.email', 'test@example.com')
      writeFileSync(join(root, 'README.md'), 'base\n')
      git(root, 'add', 'README.md')
      git(root, 'commit', '--quiet', '-m', 'base')
      const beforeBaseline = git(root, 'rev-parse', 'HEAD')

      mkdirSync(join(root, 'config'), { recursive: true })
      writeFileSync(join(root, 'config', 'product-name-baseline.txt'), '# header\n')
      git(root, 'add', 'config/product-name-baseline.txt')
      git(root, 'commit', '--quiet', '-m', 'baseline')
      const afterBaseline = git(root, 'rev-parse', 'HEAD')

      expect(() => readPriorBaseline(root, { PRODUCT_NAME_BASELINE_REF: 'missing-ref' })).toThrow(
        /cannot read prior baseline ref/
      )
      expect(readPriorBaseline(root, { PRODUCT_NAME_BASELINE_REF: beforeBaseline })).toBeNull()
      expect(readPriorBaseline(root, { PRODUCT_NAME_BASELINE_REF: afterBaseline })).toContain(
        '# header'
      )
      expect(() => readPriorBaseline(root, {})).toThrow(/no prior baseline ref/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
