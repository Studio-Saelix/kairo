import { describe, expect, it } from 'vitest'
import {
  normalizeMiotsuRepositoryRef,
  parseMiotsuRepositoryRef,
  resolveMiotsuBuildRepository
} from './miotsu-build-repository-map'

const candidates = [
  { repoId: 'repo-a', origin: { host: 'github.com', path: 'acme/miotsu' }, local: true },
  { repoId: 'repo-b', origin: { host: 'github.com', path: 'acme/other' }, local: true },
  { repoId: 'repo-remote', origin: { host: 'github.com', path: 'acme/remote' }, local: false },
  { repoId: 'repo-fork', origin: { host: 'github.com', path: 'alice/kairo' }, local: true }
]

describe('Miotsu build repository mapping', () => {
  it('keeps the forge host when one is named and a bare ref stays bare', () => {
    expect(normalizeMiotsuRepositoryRef('acme/miotsu')).toBe('acme/miotsu')
    expect(normalizeMiotsuRepositoryRef('github.com/Acme/Miotsu.git')).toBe(
      'github.com/acme/miotsu'
    )
    expect(normalizeMiotsuRepositoryRef('git@github.com:acme/miotsu.git')).toBe(
      'github.com/acme/miotsu'
    )
    expect(normalizeMiotsuRepositoryRef('https://github.com/acme/miotsu.git')).toBe(
      'github.com/acme/miotsu'
    )
    expect(parseMiotsuRepositoryRef('not-github.example/acme/app')?.host).toBe('not-github.example')
  })

  it('maps a checked project by its origin host and path', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'ACME/Miotsu',
      provider: 'github',
      allowedRepoIds: ['repo-a'],
      mappings: [],
      candidates
    })
    expect(resolved).toEqual({
      ok: true,
      repoId: 'repo-a',
      repositoryRef: 'github.com/acme/miotsu',
      origin: { host: 'github.com', path: 'acme/miotsu' }
    })
  })

  it('refuses a lookalike host for a bare ref', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'Studio-Saelix/kairo',
      provider: 'github',
      allowedRepoIds: ['repo-lookalike'],
      mappings: [],
      candidates: [
        {
          repoId: 'repo-lookalike',
          origin: { host: 'not-github.example', path: 'studio-saelix/kairo' },
          local: true
        }
      ]
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('no-match')
  })

  it('does not use a fork whose origin differs, even with the same upstream', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'Studio-Saelix/kairo',
      provider: 'github',
      allowedRepoIds: ['repo-fork'],
      mappings: [],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('no-match')
  })

  it('refuses an override that names an unchecked project', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      provider: 'github',
      allowedRepoIds: ['repo-a'],
      mappings: [{ repositoryRef: 'acme/miotsu', repoId: 'repo-b' }],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('mapping-unchecked')
  })

  it('refuses an override whose checked project origin does not match', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      provider: 'github',
      allowedRepoIds: ['repo-a', 'repo-b'],
      mappings: [{ repositoryRef: 'acme/miotsu', repoId: 'repo-b' }],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('mapping-mismatch')
  })

  it('never lets a host-bearing override replace the objective host', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'evil.example/acme/app',
      allowedRepoIds: ['repo-app'],
      mappings: [{ repositoryRef: 'github.com/acme/app', repoId: 'repo-app' }],
      candidates: [
        {
          repoId: 'repo-app',
          origin: { host: 'github.com', path: 'acme/app' },
          local: true
        }
      ]
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('mapping-host-mismatch')
  })

  it('refuses two overrides with the same path instead of taking the first', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      provider: 'github',
      allowedRepoIds: ['repo-a', 'repo-b'],
      mappings: [
        { repositoryRef: 'acme/miotsu', repoId: 'repo-a' },
        { repositoryRef: 'github.com/acme/miotsu', repoId: 'repo-b' }
      ],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('ambiguous')
  })

  it('refuses rather than guessing when no project is enabled', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      provider: 'github',
      allowedRepoIds: [],
      mappings: [],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.reason).toContain('Settings > Integrations > Miotsu')
  })

  it('refuses a bare ref with no forge host even when an override names one', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      allowedRepoIds: ['repo-a'],
      mappings: [{ repositoryRef: 'github.com/acme/miotsu', repoId: 'repo-a' }],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('no-host')
  })

  it('refuses two checked projects with the same origin', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/miotsu',
      provider: 'github',
      allowedRepoIds: ['repo-a', 'repo-c'],
      mappings: [],
      candidates: [
        ...candidates,
        { repoId: 'repo-c', origin: { host: 'github.com', path: 'acme/miotsu' }, local: true }
      ]
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('ambiguous')
  })

  it('refuses a project that runs on another computer', () => {
    const resolved = resolveMiotsuBuildRepository({
      repositoryRef: 'acme/remote',
      provider: 'github',
      allowedRepoIds: ['repo-remote'],
      mappings: [],
      candidates
    })
    expect(resolved.ok).toBe(false)
    expect(!resolved.ok && resolved.code).toBe('remote-only')
  })
})
