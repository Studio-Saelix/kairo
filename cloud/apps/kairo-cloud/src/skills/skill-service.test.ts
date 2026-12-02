import { describe, expect, it } from 'vitest'
import { SkillArchiveRefusal } from './skill-archive.js'
import { SkillManifestRefusal } from './skill-manifest.js'
import { redactSkillRequestPath } from './skill-request-path.js'
import { failureCodeOf } from './skill-service.js'

describe('failureCodeOf', () => {
  it.each([
    ['compressed_size_limit', 413, 'skill_package_compressed_size_limit'],
    ['expanded_size_limit', 413, 'skill_package_expanded_size_limit'],
    ['payload_limit', 413, 'skill_package_total_size_limit'],
    ['file_size_limit', 413, 'skill_package_file_size_limit'],
    ['file_count_limit', 413, 'skill_package_file_count_limit'],
    ['manifest_size_limit', 413, 'skill_package_manifest_size_limit'],
    ['digest_mismatch', 400, 'skill_package_archive_invalid'],
    ['path_invalid', 400, 'skill_package_archive_invalid'],
    ['tar_entry_type_invalid', 400, 'skill_package_archive_invalid']
  ])('maps %s to a coded refusal', (reason, status, code) => {
    expect(failureCodeOf(new SkillArchiveRefusal(reason))).toMatchObject({ status, code, reason })
  })

  it('maps a manifest refusal to the archive code', () => {
    expect(failureCodeOf(new SkillManifestRefusal('skill_markdown_missing'))).toMatchObject({
      status: 400,
      code: 'skill_package_archive_invalid'
    })
  })

  it('never lets an unknown error become a 500 body without a code', () => {
    expect(failureCodeOf(new Error('boom'))).toMatchObject({
      status: 400,
      code: 'skill_package_archive_invalid'
    })
  })
})

describe('redactSkillRequestPath', () => {
  it('keeps capability segments out of logs', () => {
    expect(redactSkillRequestPath('/v1/skill-shares/abc123')).toBe('/v1/skill-shares/:id')
    expect(redactSkillRequestPath('/v1/skill-shares/abc123/download-grants')).toBe(
      '/v1/skill-shares/:id/download-grants'
    )
    expect(redactSkillRequestPath('/v1/skill-grants/a.b.c')).toBe('/v1/skill-grants/:id')
    expect(redactSkillRequestPath('/skills/share/abc123')).toBe('/skills/share/:id')
  })

  it('leaves ordinary paths untouched', () => {
    expect(redactSkillRequestPath('/v1/skill-packages/pkg-1')).toBe('/v1/skill-packages/pkg-1')
    expect(redactSkillRequestPath('/healthz')).toBe('/healthz')
  })
})
