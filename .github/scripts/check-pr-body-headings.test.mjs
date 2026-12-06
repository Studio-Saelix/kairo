import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { VISUAL_PROOF_ERROR } from './check-pr-body-headings.mjs'

const here = import.meta.dirname
const script = resolve(here, 'check-pr-body-headings.mjs')
const template = resolve(here, '..', 'pull_request_template.md')
const directory = mkdtempSync(join(tmpdir(), 'check-pr-body-headings-'))
let counter = 0

after(() => {
  rmSync(directory, { recursive: true, force: true })
})

function body(visualProof) {
  return [
    '## ELI5',
    'A short summary.',
    '',
    '## What Changed',
    'What changed.',
    '',
    '## Why',
    'Why.',
    '',
    '## Linked Issue',
    'Fixes #1',
    '',
    '## Visual Proof',
    visualProof,
    '',
    '## Testing',
    'Tests.',
    '',
    '## Performance',
    'None.',
    '',
    '## Risk',
    '**Level:** Low',
    '',
    '## Checklist',
    '- [x] Small and focused, one concern',
    ''
  ].join('\n')
}

function runBody(bodyText) {
  const path = join(directory, `body-${counter}.md`)
  counter += 1
  writeFileSync(path, bodyText)
  return spawnSync(process.execPath, [script, path], { encoding: 'utf8' })
}

function run(visualProof) {
  return runBody(body(visualProof))
}

function assertFailure(result) {
  assert.equal(result.status, 1)
  assert.equal(result.stdout.trim(), VISUAL_PROOF_ERROR)
}

describe('Visual Proof comments', () => {
  it('rejects an image inside a complete comment', () => {
    assertFailure(run('<!-- ![Card](https://example.com/card.png) -->'))
  })

  it('rejects an image after an orphan opener', () => {
    assertFailure(run('<!-- orphaned opener\n![Card](https://example.com/card.png)'))
  })
})

describe('Visual Proof proof shapes', () => {
  it('accepts a real image URL', () => {
    const result = run('![Card](https://example.com/card.png)')

    assert.equal(result.status, 0, result.stdout)
  })

  it('accepts a real GitHub attachment link', () => {
    const result = run(
      'https://github.com/user-attachments/assets/1ac5c0d7-fdd0-4304-9805-a602e4589854'
    )

    assert.equal(result.status, 0, result.stdout)
  })

  it('accepts an HTML image with a source', () => {
    const result = run('<img src="https://example.com/card.png" alt="Card" width="384">')

    assert.equal(result.status, 0, result.stdout)
  })

  it('accepts a video link with a real path', () => {
    const result = run('https://www.youtube.com/watch?v=abc123')

    assert.equal(result.status, 0, result.stdout)
  })

  it('accepts a signed media URL', () => {
    const result = run('https://cdn.example.com/shot.png?X-Amz-Signature=abc')

    assert.equal(result.status, 0, result.stdout)
  })

  it('rejects a media extension before another extension', () => {
    assertFailure(run('https://example.com/report.png.txt'))
  })

  it('rejects a media extension in a query string', () => {
    assertFailure(run('https://example.com/?file=report.png'))
  })

  it('rejects a video host nested in another URL', () => {
    assertFailure(run('https://example.com/?next=https://loom.com/share/example'))
  })

  it('accepts the fallback line', () => {
    const result = run('No visual proof: backend-only change')

    assert.equal(result.status, 0, result.stdout)
  })

  it('rejects prose that names the attachment host', () => {
    assertFailure(run('Screenshots will be uploaded to user-attachments later.'))
  })

  it('rejects prose that names a video host', () => {
    assertFailure(run('See youtube.com for a demo.'))
  })

  it('rejects a bare user-images host word', () => {
    assertFailure(run('user-images.githubusercontent.com'))
  })

  it('rejects a sentence that names the loom host', () => {
    assertFailure(run('The loom.com recording is not attached yet.'))
  })

  it('rejects a markdown image whose target is prose', () => {
    assertFailure(run('![Card](the screenshot will be attached later)'))
  })

  it('rejects the raw template with comments and no content', () => {
    assertFailure(runBody(readFileSync(template, 'utf8')))
  })

  it('rejects a descriptive paragraph body', () => {
    assertFailure(
      run(
        'Independent visual check passed at this head. The card renders at ' +
          'desktop and mobile with labelled controls. Screenshots are held in ' +
          'the private delivery record: card desktop and mobile.'
      )
    )
  })
})
