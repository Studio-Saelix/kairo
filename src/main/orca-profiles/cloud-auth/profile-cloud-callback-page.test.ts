import { expect, it } from 'vitest'
import { orcaCloudCallbackOutcome } from './profile-cloud-callback-page'

it('tells the browser it signed in to Kairo', () => {
  const page = orcaCloudCallbackOutcome({ status: 'connected' })
  expect(page).toContain('Signed in to Kairo')
  expect(page).not.toContain('Signed in to Kairo')
})

it('names Kairo when the sign-in was cancelled', () => {
  const page = orcaCloudCallbackOutcome({ status: 'cancelled' })
  expect(page).toContain('Kairo sign-in was cancelled')
})
