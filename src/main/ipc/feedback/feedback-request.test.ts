import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { FEEDBACK_API_URL, postFeedback } from './feedback-request'

afterEach(() => {
  setMainHttpClient(null)
})

it('refuses to post feedback while upstream feedback is unconfigured', async () => {
  const fetch = vi.fn()
  setMainHttpClient({ proxySession: () => null, fetch })
  await expect(
    postFeedback(FEEDBACK_API_URL, {
      feedback: 'hello',
      submissionType: 'feedback',
      githubLogin: null,
      githubEmail: null,
      appVersion: '0.0.0',
      platform: 'linux',
      osRelease: 'test',
      arch: 'x64'
    })
  ).rejects.toThrow('Feedback submission is not configured for this build.')
  expect(fetch).not.toHaveBeenCalled()
})
