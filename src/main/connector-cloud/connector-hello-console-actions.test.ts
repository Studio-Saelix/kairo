import { expect, it } from 'vitest'
import { connectorHello, connectorHelloSaid } from './connector-hello'
import { fakeMachine } from './fake-connector-seam.test-fixture'

it('lists console.bots only while its switch is on, and a change of the switch is news', () => {
  let allowed = false
  const machine = fakeMachine(() => null)
  machine.consoleActions = { allowed: () => allowed, take: () => null }
  const features = () => connectorHello(machine, connectorHelloSaid(machine, null)).body.features
  const off = JSON.stringify(connectorHelloSaid(machine, null))
  expect(features()).not.toContain('console.bots')
  allowed = true
  expect(features()).toContain('console.bots')
  expect(JSON.stringify(connectorHelloSaid(machine, null))).not.toBe(off)
})
