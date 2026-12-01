// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ArtifactsPageAuthState, ArtifactsPageUnavailableState } from './ArtifactsPageStates'

afterEach(cleanup)

it('signs a signed-out owner in to Kairo when artifacts are configured', () => {
  render(<ArtifactsPageAuthState needsReconnect={false} configured />)
  expect(screen.getByRole('button', { name: 'Sign in to Kairo' })).toBeTruthy()
})

it('explains a missing artifacts service without a sign-in call to action', () => {
  render(<ArtifactsPageUnavailableState />)
  expect(screen.getByText('Artifacts are not available in this build')).toBeTruthy()
  expect(
    screen.getByText(
      'Artifact sharing is served by a separate service that Kairo Cloud does not provide yet.'
    )
  ).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText(/Sign in/)).toBeNull()
})
