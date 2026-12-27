import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmServerSignIn } from './confirm-server-sign-in'

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), refreshed: vi.fn() }))
vi.mock('../../network/main-session-fetch', () => ({ mainSessionFetch: mocks.fetch }))
vi.mock('../profile-index-store', () => ({ ensureActiveOrcaProfile: () => ({}) }))
vi.mock('./profile-cloud-auth-config', () => ({
  getOrcaCloudAuthConfig: () => ({
    configured: true,
    config: { apiBaseUrl: 'https://cloud.example' }
  })
}))
vi.mock('../cloud-session/profile-cloud-session-refresh', () => ({
  runWithFreshOrcaCloudSession: async (
    _config: unknown,
    _active: unknown,
    _path: unknown,
    operation: (session: { accessToken: string }) => Promise<unknown>
  ) => {
    try {
      return { status: 'ok', value: await operation({ accessToken: 'old' }) }
    } catch {
      mocks.refreshed()
      return { status: 'ok', value: await operation({ accessToken: 'new' }) }
    }
  }
}))

const asked = {
  verificationUrl: 'https://cloud.example/connect/ABCDEFGHJKLM',
  userCode: 'ABCD-2345'
}

beforeEach(() => {
  mocks.fetch.mockImplementation(async () => new Response(null, { status: 204 }))
})
afterEach(() => void vi.clearAllMocks())

it('confirms the request the page is for, as this computer’s account', async () => {
  await confirmServerSignIn('/data', asked)
  const [url, init] = mocks.fetch.mock.calls[0]!
  expect(String(url)).toBe('https://cloud.example/v1/server-sign-in/requests/confirm')
  expect(init.headers.authorization).toBe('Bearer old')
  expect(init.redirect).toBe('error')
  expect(JSON.parse(init.body)).toEqual({ requestId: 'ABCDEFGHJKLM', userCode: 'ABCD-2345' })
})

it('sends nothing for a page that isn’t the cloud’s own', async () => {
  await confirmServerSignIn('/data', {
    ...asked,
    verificationUrl: 'https://evil.example/connect/A'
  })
  await confirmServerSignIn('/data', { ...asked, verificationUrl: 'https://cloud.example/' })
  expect(mocks.fetch).not.toHaveBeenCalled()
})

it('asks again with a fresh sign-in after a 401', async () => {
  mocks.fetch.mockImplementationOnce(async () => new Response(null, { status: 401 }))
  await confirmServerSignIn('/data', asked)
  expect(mocks.refreshed).toHaveBeenCalledOnce()
  expect(mocks.fetch).toHaveBeenCalledTimes(2)
})

it('never fails or holds the page back', async () => {
  mocks.fetch.mockImplementation(async () => new Response(null, { status: 404 }))
  await expect(confirmServerSignIn('/data', asked)).resolves.toBeUndefined()
  mocks.fetch.mockRejectedValue(new TypeError('offline'))
  await expect(confirmServerSignIn('/data', asked)).resolves.toBeUndefined()
  vi.useFakeTimers()
  mocks.fetch.mockImplementation(() => new Promise(() => {}))
  const waiting = confirmServerSignIn('/data', asked)
  await vi.advanceTimersByTimeAsync(5_000)
  await expect(waiting).resolves.toBeUndefined()
  vi.useRealTimers()
})
