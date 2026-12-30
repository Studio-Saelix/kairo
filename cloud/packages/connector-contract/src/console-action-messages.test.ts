import { describe, expect, it } from 'vitest'
import {
  CONSOLE_ACTION_LIMITS,
  ConnectorDeliveryResultSchema,
  ConnectorDeliverySchema,
  ConsoleActionSchema
} from './index.js'

const automation = {
  do: 'automation.update',
  automationId: 'a1',
  version: 'v1',
  name: 'Morning review',
  instructions: 'Review what is open.',
  timezone: 'America/Toronto'
}

describe('console actions', () => {
  it('takes only the actions it names', () => {
    expect(
      ConsoleActionSchema.safeParse({ do: 'automation.run', automationId: 'a1' }).success
    ).toBe(true)
    expect(ConsoleActionSchema.safeParse({ do: 'terminal.open' }).success).toBe(false)
  })

  it('takes an edit that leaves the schedule alone, and none without the version it was opened at', () => {
    expect(ConsoleActionSchema.safeParse(automation).success).toBe(true)
    expect(ConsoleActionSchema.safeParse({ ...automation, version: undefined }).success).toBe(false)
  })

  it('refuses an empty answer, an empty message and a bot change that changes nothing', () => {
    const answer = { do: 'question.answer', itemId: 'i1', questionId: 'e4' }
    expect(ConsoleActionSchema.safeParse({ ...answer, answers: [{ options: [] }] }).success).toBe(
      false
    )
    expect(ConsoleActionSchema.safeParse({ ...answer, answers: [{ options: [0] }] }).success).toBe(
      true
    )
    expect(
      ConsoleActionSchema.safeParse({ do: 'bot.message', botId: 'b1', text: '  ' }).success
    ).toBe(false)
    expect(ConsoleActionSchema.safeParse({ do: 'bot.update', botId: 'b1' }).success).toBe(false)
  })

  it('caps what a person can write', () => {
    const message = (length: number) =>
      ConsoleActionSchema.safeParse({ do: 'bot.message', botId: 'b1', text: 'x'.repeat(length) })
        .success
    expect(message(CONSOLE_ACTION_LIMITS.text)).toBe(true)
    expect(message(CONSOLE_ACTION_LIMITS.text + 1)).toBe(false)
  })

  it('travels as a delivery of its own source, and answers with what was opened', () => {
    const delivery = {
      deliveryId: 'd1',
      seq: 1,
      expiresAt: 1,
      conversation: { source: 'console', externalId: 'bot:b1' },
      kind: 'console_action',
      action: { do: 'bot.pause', botId: 'b1', paused: true }
    }
    expect(ConnectorDeliverySchema.safeParse(delivery).success).toBe(true)
    expect(
      ConnectorDeliverySchema.safeParse({
        ...delivery,
        conversation: { source: 'slack', externalId: 'x' }
      }).success
    ).toBe(false)
    const opened = {
      outcome: 'accepted',
      console: {
        bot: {
          name: 'Ada',
          purpose: { text: '', version: 'v' },
          notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true }
        }
      }
    }
    expect(ConnectorDeliveryResultSchema.parse(opened)).toEqual(opened)
  })
})
