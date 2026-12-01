import { describe, expect, it } from 'vitest'
import { AskParams, CheckParams } from './orchestration-params'

// The CLI sends the name it was invoked as so a receipt can quote it back. Kairo's CLI sends
// `kairo`, which the schema refused while it still listed upstream's names only: every
// `orchestration check` and `ask` from a Kairo terminal failed with invalid_argument.
describe('compatibility command names an agent may present', () => {
  it('accepts the command the Kairo CLI actually sends', () => {
    expect(CheckParams.safeParse({ compatibilityCliCommand: 'kairo' }).success).toBe(true)
  })

  it.each(['kairo', 'kairo-dev', 'orca', 'orca-ide', 'orca-dev'])('accepts %s', (command) => {
    expect(CheckParams.safeParse({ compatibilityCliCommand: command }).success).toBe(true)
    expect(AskParams.safeParse({ question: 'why', compatibilityCliCommand: command }).success).toBe(
      true
    )
  })

  it('still refuses a name no launcher uses', () => {
    expect(CheckParams.safeParse({ compatibilityCliCommand: 'not-a-launcher' }).success).toBe(false)
  })

  it('accepts a packaged Kairo launcher on Windows', () => {
    expect(
      AskParams.safeParse({
        question: 'why',
        compatibilityCliCommand: 'kairo',
        compatibilityWindowsCommand: 'kairo'
      }).success
    ).toBe(true)
  })
})
