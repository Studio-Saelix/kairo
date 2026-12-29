import { describe, expect, it } from 'vitest'
import type { CliInstallStatus } from '../../../shared/cli/cli-install-types'
import { resolveCliInstallEnvironment } from './cli-install-environment'
import { CliInstallLocation } from './cli-install-location'

const inspection = {
  inspectSymlink: async (): Promise<CliInstallStatus> => {
    throw new Error('not used: this probe only resolves command paths')
  }
}

function options(platform: NodeJS.Platform, isPackaged: boolean) {
  return {
    platform,
    isPackaged,
    userDataPath: '/home/me/.config/Kairo',
    resourcesPath: '/opt/Kairo/resources',
    execPath: '/opt/Kairo/kairo',
    appPath: '/opt/Kairo/resources/app.asar',
    homePath: '/home/me',
    // Forward slashes keep the probe readable on any host; the installer joins with the host path API.
    localAppDataPath: 'C:/Users/me/AppData/Local',
    processPathEnv: '',
    // The host's real /usr/local/bin decides the packaged macOS path; pin the empty-slot fallback.
    defaultMacCommandPath: '/home/me/.local/bin/kairo'
  }
}

function commandPathFor(platform: NodeJS.Platform, isPackaged: boolean): string | null {
  const environment = resolveCliInstallEnvironment(options(platform, isPackaged))
  const spec = new CliInstallLocation(environment, inspection).resolveInstallSpec()
  return spec?.commandPath.replaceAll('\\', '/') ?? null
}

function commandNameFor(platform: NodeJS.Platform, isPackaged: boolean): string {
  return resolveCliInstallEnvironment(options(platform, isPackaged)).commandName
}

describe('CLI command path identity', () => {
  it('installs only Kairo-named commands on every platform', () => {
    expect(commandPathFor('linux', true)).toBe('/home/me/.local/bin/kairo')
    expect(commandPathFor('darwin', true)).toBe('/home/me/.local/bin/kairo')
    expect(commandPathFor('win32', true)).toBe(
      'C:/Users/me/AppData/Local/Programs/Kairo/bin/kairo.cmd'
    )
  })

  it('gives development builds their own command, never the production one', () => {
    expect(commandPathFor('linux', false)).toBe('/home/me/.local/bin/kairo-dev')
    expect(commandPathFor('darwin', false)).toBe('/usr/local/bin/kairo-dev')
    expect(commandPathFor('win32', false)).toBe(
      'C:/Users/me/AppData/Local/Programs/Kairo Dev/bin/kairo-dev.cmd'
    )
  })

  it('never resolves to an executable name Kairo owns', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      for (const isPackaged of [true, false]) {
        const commandPath = commandPathFor(platform, isPackaged) ?? ''
        expect(commandPath.toLowerCase()).not.toMatch(/[\\/]orca(?:-ide|-dev)?(?:\.cmd)?$/)
      }
    }
  })

  it('reports the resolved command name the installer uses', () => {
    expect(commandNameFor('linux', true)).toBe('kairo')
    expect(commandNameFor('win32', true)).toBe('kairo.cmd')
    expect(commandNameFor('linux', false)).toBe('kairo-dev')
  })
})
