import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveCompatibilityCliCommand,
  resolvePackagedWindowsCompatibilityCommand,
  withInvokedCliCommandInNextStep
} from './runtime-compatibility'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolvePackagedWindowsCompatibilityCommand', () => {
  it('accepts the packaged launcher path a shared tool process publishes', () => {
    vi.stubEnv('ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv(
      'KAIRO_CLI_COMMAND',
      'C:\\Users\\alice\\AppData\\Local\\Programs\\kairo\\resources\\bin\\kairo.exe'
    )
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('kairo')
  })

  it('accepts mixed-case Windows executable basenames', () => {
    vi.stubEnv('ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('KAIRO_CLI_COMMAND', 'C:\\Program Files\\Kairo\\resources\\bin\\Kairo.exe')
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('kairo')
  })

  it('still refuses anything that is not the Kairo launcher', () => {
    vi.stubEnv('ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('KAIRO_CLI_COMMAND', 'C:\\Tools\\kairo-dev.exe')
    expect(() => resolvePackagedWindowsCompatibilityCommand()).toThrow(
      'did not provide a valid resume command'
    )
  })
})

describe('resolveCompatibilityCliCommand', () => {
  it('names a dev launcher path as kairo-dev', () => {
    vi.stubEnv('KAIRO_CLI_COMMAND', '/home/alice/kairo/out/kairo-dev')
    expect(resolveCompatibilityCliCommand()).toBe('kairo-dev')
  })

  it('falls back to kairo when nothing selects another launcher', () => {
    expect(resolveCompatibilityCliCommand()).toBe('kairo')
  })
})

describe('withInvokedCliCommandInNextStep', () => {
  it.runIf(process.platform === 'linux')(
    'rewrites executable commands without corrupting quoted selectors',
    () => {
      vi.stubEnv('ORCA_CLI_COMMAND', 'orca-ide')
      expect(
        withInvokedCliCommandInNextStep(
          "Run `kairo computer get-app-state --app <app> --json --environment 'orca dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `orca-ide computer get-app-state --app <app> --json --environment 'orca dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "Run `kairo computer get-app-state --app <app> --json --environment 'run orca dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `orca-ide computer get-app-state --app <app> --json --environment 'run orca dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "kairo status --environment 'it'\\''$ orca `orca dev`' --json"
        )
      ).toBe("orca-ide status --environment 'it'\\''$ orca `orca dev`' --json")
      expect(
        withInvokedCliCommandInNextStep(
          "Do not re-run 'kairo open' to recover, or check 'kairo status --json'."
        )
      ).toBe("Do not re-run 'orca-ide open' to recover, or check 'orca-ide status --json'.")
      expect(withInvokedCliCommandInNextStep('Element "a`b" not found. Run `orca snapshot`.')).toBe(
        'Element "a`b" not found. Run `orca-ide snapshot`.'
      )
    }
  )
})
