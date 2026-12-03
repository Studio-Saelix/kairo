// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RecoverableRenderErrorBoundary } from './RecoverableRenderErrorBoundary'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Child({ shouldThrow }: { shouldThrow: () => boolean }): React.JSX.Element {
  if (shouldThrow()) {
    throw new Error('isolated render failure')
  }
  return <div>recovered child</div>
}

const boundary = (shouldThrow: () => boolean, resetKey: number): React.JSX.Element => (
  <RecoverableRenderErrorBoundary
    boundaryId="test.boundary"
    surface="page"
    reportAsCrash={false}
    resetKey={resetKey}
    title="Test surface failed"
    description="Retry this surface."
  >
    <Child shouldThrow={shouldThrow} />
  </RecoverableRenderErrorBoundary>
)

it('shows the title, description and Retry, then re-renders the child after Retry', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let shouldThrow = true
  render(boundary(() => shouldThrow, 1))

  expect(screen.getByRole('alert').textContent).toContain('Test surface failed')
  expect(screen.getByRole('alert').textContent).toContain('Retry this surface.')
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()

  shouldThrow = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(screen.getByText('recovered child')).toBeTruthy()
})

it('clears the error when resetKey changes', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let shouldThrow = true
  const view = render(boundary(() => shouldThrow, 1))
  expect(screen.getByRole('alert')).toBeTruthy()

  shouldThrow = false
  view.rerender(boundary(() => shouldThrow, 2))
  expect(screen.getByText('recovered child')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})
