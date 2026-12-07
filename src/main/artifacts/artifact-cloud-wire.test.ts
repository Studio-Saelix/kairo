import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARTIFACT_WIRE_KEYS } from '../../../cloud/apps/kairo-cloud/src/artifacts/artifact-wire'
import type * as ArtifactCloudConfig from './artifact-cloud-config'
import type * as ArtifactCloudRequest from './artifact-cloud-request'

const KAIRO_ORIGIN = 'https://cloud.kairo.example.test'

type WireKey = (typeof ARTIFACT_WIRE_KEYS)[number]

// Exhaustive by construction: a server field rename changes ARTIFACT_WIRE_KEYS and breaks this file
// at typecheck time, so the stub cannot keep passing against a contract the server no longer serves.
const ARTIFACT_WIRE_VALUES: Record<WireKey, unknown> = {
  byteSize: 8,
  createdAt: '2026-12-01T00:00:00.000Z',
  deletedAt: null,
  expiresAt: '2026-12-31T00:00:00.000Z',
  originalFileName: 'x.html',
  renderedContentType: 'text/html',
  slug: 'a'.repeat(26),
  sourceContentType: 'text/html',
  title: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
  version: 1
}

function artifactWire(overrides: Partial<Record<WireKey, unknown>> = {}): Record<WireKey, unknown> {
  return { ...ARTIFACT_WIRE_VALUES, ...overrides }
}

// The seam reads its compile-time flags when the module is first evaluated, so the build is set
// once here and the modules are imported after it; each case then only varies env and fetch.
globalThis.__KAIRO_CLOUD_BUILD__ = { configured: true, apiUrl: KAIRO_ORIGIN }
const { artifactRequest }: typeof ArtifactCloudRequest = await import('./artifact-cloud-request')
const { resolveArtifactCloudApiUrl, allowsArtifactCloudAuthOverride }: typeof ArtifactCloudConfig =
  await import('./artifact-cloud-config')

type FetchCall = { url: string; init: RequestInit }

// Records what the client sent without reaching into mock internals.
function stubFetch(response: Response): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal(
    'fetch',
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      calls.push({ url: String(input), init: init ?? {} })
      return response
    }
  )
  return calls
}

function onlyCall(calls: FetchCall[]): FetchCall {
  const [call] = calls
  if (calls.length !== 1 || call === undefined) {
    throw new Error(`expected exactly one fetch call, saw ${calls.length}`)
  }
  return call
}

function headersOf(init: RequestInit): Record<string, string> {
  return Object.fromEntries(new Headers(init.headers).entries())
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('artifact API wire contract', () => {
  it('lists with a bearer GET and an encoded cursor, and parses the page', async () => {
    const calls = stubFetch(
      new Response(
        JSON.stringify({
          artifacts: [{ artifact: artifactWire(), shareUrl: 'u' }],
          nextCursor: 'next'
        }),
        { status: 200 }
      )
    )

    const page = await artifactRequest<{
      artifacts: { artifact: Record<string, unknown> }[]
      nextCursor?: string
    }>(KAIRO_ORIGIN, 'access-token', `?cursor=${encodeURIComponent('a b/c')}`)

    const { url, init } = onlyCall(calls)
    expect(url).toBe(`${KAIRO_ORIGIN}/v1/artifacts?cursor=a%20b%2Fc`)
    expect(init.method).toBe('GET')
    expect(headersOf(init)).toEqual({ authorization: 'Bearer access-token' })
    expect(init.body).toBeUndefined()
    expect(init.redirect).toBe('error')
    expect(Object.keys(page.artifacts[0]?.artifact ?? {}).sort()).toEqual(
      [...ARTIFACT_WIRE_KEYS].sort()
    )
    expect(page.nextCursor).toBe('next')
  })

  it('creates with an idempotency key and returns the edit token only in that response', async () => {
    const calls = stubFetch(
      new Response(
        JSON.stringify({
          artifact: artifactWire({ slug: 'a'.repeat(26) }),
          shareUrl: 'u',
          editToken: 'edit'
        }),
        { status: 201 }
      )
    )

    const created = await artifactRequest<{
      editToken: string
      artifact: Record<string, unknown>
    }>(KAIRO_ORIGIN, 'access-token', '', {
      method: 'POST',
      idempotencyKey: 'intent-1',
      body: { content: '<p>x</p>', contentType: 'text/html', fileName: 'x.html' }
    })

    const { url, init } = onlyCall(calls)
    expect(url).toBe(`${KAIRO_ORIGIN}/v1/artifacts`)
    expect(init.method).toBe('POST')
    expect(headersOf(init)).toEqual({
      authorization: 'Bearer access-token',
      'idempotency-key': 'intent-1',
      'content-type': 'application/json'
    })
    expect(JSON.parse(String(init.body))).toEqual({
      content: '<p>x</p>',
      contentType: 'text/html',
      fileName: 'x.html'
    })
    expect(Object.keys(created.artifact).sort()).toEqual([...ARTIFACT_WIRE_KEYS].sort())
    expect(created.editToken).toBe('edit')
  })

  it('updates with the Kairo edit-token header, never the Kairo one', async () => {
    const calls = stubFetch(new Response(JSON.stringify({ artifact: {} }), { status: 200 }))

    await artifactRequest(KAIRO_ORIGIN, 'access-token', `/${'a'.repeat(26)}`, {
      method: 'PUT',
      editToken: 'edit-token',
      body: { content: 'x', contentType: 'text/markdown', fileName: 'x.md' }
    })

    const { url, init } = onlyCall(calls)
    expect(url).toBe(`${KAIRO_ORIGIN}/v1/artifacts/${'a'.repeat(26)}`)
    expect(init.method).toBe('PUT')
    expect(headersOf(init)['x-kairo-edit-token']).toBe('edit-token')
    expect(headersOf(init)['x-orca-edit-token']).toBeUndefined()
  })

  it('reads a 204 as undefined and a 404 as the client error type', async () => {
    const deletes = stubFetch(new Response(null, { status: 204 }))
    await expect(
      artifactRequest(KAIRO_ORIGIN, 'access-token', '/a', { method: 'DELETE' })
    ).resolves.toBeUndefined()
    expect(onlyCall(deletes).init.method).toBe('DELETE')

    stubFetch(new Response(JSON.stringify({ code: 'artifact_not_found' }), { status: 404 }))
    await expect(
      artifactRequest(KAIRO_ORIGIN, 'access-token', '/a', { method: 'DELETE' })
    ).rejects.toMatchObject({
      name: 'OrcaCloudRequestError',
      statusCode: 404,
      errorCode: 'artifact_not_found'
    })
  })

  it('turns the exact 429 body into the rate-limit error the UI renders', async () => {
    stubFetch(
      new Response(
        JSON.stringify({
          retryAfterSeconds: 12,
          resetAt: '2026-12-01T00:00:12.000Z',
          scope: 'account',
          limit: 60,
          windowSeconds: 3600,
          message: 'Too many artifact requests. Try again later.',
          code: 'artifact_rate_limited'
        }),
        { status: 429, headers: { 'retry-after': '12' } }
      )
    )

    let failure: unknown = null
    try {
      await artifactRequest(KAIRO_ORIGIN, 'access-token', '')
    } catch (error) {
      failure = error
    }

    expect(failure).toBeInstanceOf(Error)
    if (!(failure instanceof Error)) {
      throw new Error('expected an Error')
    }
    expect(failure.name).toBe('ArtifactCloudRateLimitError')
    expect(failure.message).toContain('Too many artifact requests')
    expect('data' in failure ? failure.data : undefined).toMatchObject({
      retryAfterSeconds: 12,
      scope: 'account',
      limit: 60,
      windowSeconds: 3600
    })
  })
})

describe('artifact origin resolution', () => {
  it('defaults to the resolved Kairo Cloud origin and accepts it explicitly', () => {
    expect(resolveArtifactCloudApiUrl(undefined, {}, false)).toBe(KAIRO_ORIGIN)
    expect(
      resolveArtifactCloudApiUrl(undefined, { KAIRO_ARTIFACTS_API_URL: KAIRO_ORIGIN }, false)
    ).toBe(KAIRO_ORIGIN)
  })

  it('ignores the Kairo override and refuses a host that is not the Kairo origin', () => {
    expect(
      resolveArtifactCloudApiUrl(
        undefined,
        { ORCA_ARTIFACTS_API_URL: 'https://share.onorca.dev' },
        false
      )
    ).toBe(KAIRO_ORIGIN)
    expect(() => resolveArtifactCloudApiUrl('https://share.onorca.dev', {}, false)).toThrow(
      /Kairo Cloud origin/
    )
  })

  it('allows loopback only outside a packaged build', () => {
    expect(resolveArtifactCloudApiUrl('http://127.0.0.1:52100', {}, false)).toBe(
      'http://127.0.0.1:52100'
    )
    expect(() => resolveArtifactCloudApiUrl('http://127.0.0.1:52100', {}, true)).toThrow(/HTTPS/)
    expect(() =>
      resolveArtifactCloudApiUrl('https://cloud.kairo.example.test/path', {}, false)
    ).toThrow(/origin/)
  })

  it('keeps the dev-only auth override behind the Kairo policy', () => {
    expect(allowsArtifactCloudAuthOverride({ NODE_ENV: 'development' }, false)).toBe(true)
    expect(allowsArtifactCloudAuthOverride({ NODE_ENV: 'production' }, false)).toBe(false)
    expect(allowsArtifactCloudAuthOverride({ NODE_ENV: 'development' }, true)).toBe(false)
  })
})
