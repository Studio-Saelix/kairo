// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MiotsuUnavailable } from './miotsu-unavailable'

afterEach(cleanup)

function renderUnavailable(
  overrides: Partial<Parameters<typeof MiotsuUnavailable>[0]> = {}
): ReturnType<typeof vi.fn> {
  const onOpenSettings = vi.fn()
  render(
    <MiotsuUnavailable
      actionError={null}
      canManageTokens={false}
      canVerify={false}
      error={null}
      tokenState={null}
      onManageTokens={() => {}}
      onOpenSettings={onOpenSettings}
      onRefresh={() => {}}
      onVerify={() => {}}
      {...overrides}
    />
  )
  return onOpenSettings
}

it('turns a disconnected provider into a settings action, not an empty list', () => {
  const onOpenSettings = renderUnavailable()
  expect(screen.getByText('Miotsu is not connected')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Open Miotsu settings' }))
  expect(onOpenSettings).toHaveBeenCalledTimes(1)
})

it('explains a rejected token and offers verify plus token management', () => {
  renderUnavailable({
    canManageTokens: true,
    canVerify: true,
    error: { code: 'reauth_required', message: 'Miotsu rejected this token.' },
    tokenState: 'rejected'
  })
  expect(screen.getByText('Miotsu rejected this token')).toBeTruthy()
  expect(screen.getByText('Miotsu rejected this token.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Verify connection' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Manage tokens in Miotsu' })).toBeTruthy()
})

it('titles a forbidden list explicitly and offers Retry and Verify', () => {
  renderUnavailable({
    canVerify: true,
    error: { code: 'forbidden', message: 'Miotsu denied this project.' }
  })
  expect(screen.getByText('Miotsu denied access to this project')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Verify connection' })).toBeTruthy()
  expect(screen.queryByText('Miotsu is not connected')).toBeNull()
})

it('names a missing token without offering a useless retry', () => {
  renderUnavailable({ canManageTokens: true, tokenState: 'missing' })
  expect(screen.getByText('Kairo has no saved Miotsu token')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})
