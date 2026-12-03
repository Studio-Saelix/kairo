import { expect, it } from 'vitest'
import { getRemoteServerNewerThanClientVersion } from './remote-server-version-skew'

it('does not report an inherited remote server as newer than a Kairo client', () => {
  expect(
    getRemoteServerNewerThanClientVersion({ currentVersion: '1.4.214', clientVersion: '0.1.0' })
  ).toBeNull()
})

it('reports a genuinely newer server inside the Kairo line', () => {
  expect(
    getRemoteServerNewerThanClientVersion({ currentVersion: '0.1.1', clientVersion: '0.1.0' })
  ).toBe('0.1.0')
})
