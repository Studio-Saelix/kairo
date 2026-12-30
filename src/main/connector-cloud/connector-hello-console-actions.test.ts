import { expect, it } from 'vitest'
import type { ConsoleGroup } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import { connectorHello, connectorHelloSaid } from './connector-hello'
import { fakeMachine } from './fake-connector-seam.test-fixture'

it('lists each group only while its switch is on, and a change of a switch is news', () => {
  const on = new Set<ConsoleGroup>()
  const machine = fakeMachine(() => null)
  machine.consoleActions = { allowed: (group) => on.has(group), take: () => null }
  const features = () => connectorHello(machine, connectorHelloSaid(machine, null)).body.features
  const off = JSON.stringify(connectorHelloSaid(machine, null))
  expect(features()).not.toContain('console.bots')
  on.add('pulls')
  expect(features()).toContain('console.pulls')
  expect(features()).not.toContain('console.bots')
  expect(features()).not.toContain('console.chats')
  expect(JSON.stringify(connectorHelloSaid(machine, null))).not.toBe(off)
  on.add('bots')
  expect(features()).toEqual(expect.arrayContaining(['console.bots', 'console.pulls']))
})
