import { describe, expect, it } from 'vitest'
import {
  buildAwsOidcTrustPolicyJson,
  buildProjectOidcClaims,
  ORCA_CLOUD_OIDC_AUDIENCE
} from './project-cloud-oidc-contract'
import {
  resolveCloudSnapshotBuildPolicy,
  unifyLegacyCloudProject
} from './project-cloud-target-adapter'

const TEST_ISSUER = 'https://issuer.example.test'

describe('Project Cloud OIDC contract & snapshot hygiene', () => {
  it('mints short-lived principal-scoped OIDC claims and least-privilege AWS trust policy', () => {
    const claims = buildProjectOidcClaims({
      orgId: 'org_acme',
      projectId: 'proj_123',
      principalKind: 'bot',
      principalId: 'bot_deploy',
      issuer: TEST_ISSUER,
      nowSeconds: 1_700_000_000
    })
    expect(claims.iss).toBe(TEST_ISSUER)
    expect(claims.aud).toBe(ORCA_CLOUD_OIDC_AUDIENCE)
    expect(claims.sub).toBe('org:org_acme:project:proj_123:principal:bot:bot_deploy')
    expect(claims.exp - claims.iat).toBe(300)

    const policy = JSON.parse(
      buildAwsOidcTrustPolicyJson({
        orgId: 'org_acme',
        projectId: 'proj_123',
        issuer: TEST_ISSUER,
        awsAccountId: '123456789012'
      })
    )
    expect(policy.Statement[0].Principal.Federated).toBe(
      'arn:aws:iam::123456789012:oidc-provider/issuer.example.test'
    )
    expect(policy.Statement[0].Condition.StringLike['issuer.example.test:sub']).toBe(
      'org:org_acme:project:proj_123:principal:*'
    )
  })

  it('refuses to mint claims or a trust policy without an explicit issuer', () => {
    expect(() =>
      buildProjectOidcClaims({
        orgId: 'org_acme',
        projectId: 'proj_123',
        principalKind: 'bot',
        principalId: 'bot_deploy',
        issuer: ''
      })
    ).toThrow(/explicit issuer/)
    expect(() =>
      buildAwsOidcTrustPolicyJson({ orgId: 'org_acme', projectId: 'proj_123', issuer: ' ' })
    ).toThrow(/explicit issuer/)
  })

  it('excludes runtime-only secrets from snapshot builds and preserves initialize script', () => {
    const project = unifyLegacyCloudProject({
      environment: {
        id: 'env_1',
        name: 'Acme Cloud',
        repos: [{ url: 'https://github.com/acme/api.git' }],
        installScript: 'pnpm install --frozen-lockfile',
        envVarNames: ['NPM_TOKEN']
      }
    })
    project.config = {
      ...project.config,
      secretDeclarations: [
        { name: 'NPM_TOKEN', required: true, stage: 'build' },
        { name: 'BUILD_AND_RUN', required: true, stage: 'both' },
        { name: 'PROD_DB_URL', required: true, stage: 'runtime' },
        { name: 'DEFAULT_RUNTIME_SECRET', required: true }
      ]
    }
    const buildPolicy = resolveCloudSnapshotBuildPolicy({ project })
    expect(buildPolicy.initializeScript).toBe('pnpm install --frozen-lockfile')
    expect(buildPolicy.allowedBuildSecretNames).toEqual(['NPM_TOKEN', 'BUILD_AND_RUN'])
  })
})
