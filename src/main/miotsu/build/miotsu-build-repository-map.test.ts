import { describe, expect, it } from 'vitest'
import {
  normalizeMiotsuRepositoryRef,
  resolveMiotsuBuildRepository
} from './miotsu-build-repository-map'

const candidates = [
  { repoId: 'repo-a', remoteIdentityRefs: ['acme/miotsu'], local: true },
  { repoId: 'repo-b', remoteIdentityRefs: ['acme/other'], local: true },
  { repoId: 'repo-remote', remoteIdentityRefs: ['acme/remote'], local: false }
]

describe('Miotsu build repository mapping', () => {
  it('normalizes owner/name, a host prefix and a pasted remote URL', () => {
    expect(normalizeMiotsuRepositoryRef('acme/miotsu')).toBe('acme/miotsu')
    expect(normalizeMiotsuRepositoryRef('github.com/Acme/Miotsu.git')).toBe('acme/miotsu')
    expect(normalizeMiotsuRepositoryRef('git@github.com:acme/miotsu.git')).toBe('acme/miotsu')
    expect(normalizeMiotsuRepositoryRef('https://github.com/acme/miotsu.git')).toBe('acme/miotsu')
  })

  it('maps an enabled project by its remote identity without a prompt', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'ACME/Miotsu',
      allowedRepoIds: ['repo-a'],
      mappings: [],
      candidates
    })
    expect(resolved).toEqual({ ok: true, repoId: 'repo-a', repositoryRef: 'acme/miotsu' })
  })

  it('lets an explicit mapping win over identity matching', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      allowedRepoIds: ['repo-a'],
      mappings: [{ repositoryRef: 'acme/miotsu', repoId: 'repo-b' }],
      candidates
    })
    expect(resolved).toEqual({ ok: true, repoId: 'repo-b', repositoryRef: 'acme/miotsu' })
  })

  it('refuses rather than guessing when no project is enabled', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      allowedRepoIds: [],
      mappings: [],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.reason).toContain('Settings > Integrations > Miotsu')
  })

  it('refuses an unmatched remote with the project remedy', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/missing',
      allowedRepoIds: ['repo-a', 'repo-b'],
      mappings: [],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('no-match')
    expect(!resolved.ok && resolved.reason).toContain('acme/missing')
  })

  it('refuses two enabled projects with the same remote', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      allowedRepoIds: ['repo-a', 'repo-c'],
      mappings: [],
      candidates: [
        ...candidates,
        { repoId: 'repo-c', remoteIdentityRefs: ['acme/miotsu'], local: true }
      ]
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('ambiguous')
  })

  it('refuses a project that runs on another computer', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/remote',
      allowedRepoIds: ['repo-remote'],
      mappings: [],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('remote-only')
  })
})
