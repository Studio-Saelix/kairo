import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'
import { applyWindowsAppPath } from '../../pty/environment/windows-app-path'
import * as windowsEnvPath from '../../pty/environment/windows-environment-path'

const directories: string[] = []
let previousFnmDir: string | undefined

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kairo-hook-presence-'))
  directories.push(dir)
  return dir
}

function writeExecutable(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '#!/bin/sh\nexit 0\n')
  chmodSync(path, 0o755)
}

beforeEach(() => {
  previousFnmDir = process.env.FNM_DIR
  delete process.env.FNM_DIR
})

afterEach(() => {
  if (previousFnmDir === undefined) {
    delete process.env.FNM_DIR
  } else {
    process.env.FNM_DIR = previousFnmDir
  }
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('managed agent CLI presence', () => {
  it('uses the same fnm install-dir fallback as agent discovery when PATH misses Codex', async () => {
    const home = tempHome()
    const codex = join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin', 'codex')
    writeExecutable(codex)

    const presence = await detectLocalManagedAgentCliPresence(
      [{ agent: 'codex', tuiAgent: 'codex', executableCandidates: ['codex'] }],
      null,
      { pathEnv: '/usr/local/bin:/usr/bin:/bin', homeDir: home, platform: 'linux' }
    )

    expect(presence.codex).toEqual({ state: 'found', executablePath: codex })
  })

  it('reports missing when neither PATH nor install dirs contain the CLI', async () => {
    const home = tempHome()
    const presence = await detectLocalManagedAgentCliPresence(
      [{ agent: 'codex', tuiAgent: 'codex', executableCandidates: ['codex'] }],
      null,
      { pathEnv: '/usr/local/bin:/usr/bin:/bin', homeDir: home, platform: 'linux' }
    )

    expect(presence.codex).toEqual({ state: 'missing' })
  })
})

function createFileProbe(existingPaths: readonly string[]) {
  const existing = new Set(existingPaths)
  return {
    isExecutableFile: async (filePath: string) => existing.has(filePath)
  }
}

describe('detectLocalManagedAgentCliPresence', () => {
  const claudeTarget = [
    { agent: 'claude' as const, tuiAgent: 'claude' as const, executableCandidates: ['claude'] }
  ]

  it('resolves extensionless absolute Windows command overrides via PATHEXT', async () => {
    const presence = await detectLocalManagedAgentCliPresence(
      claudeTarget,
      { agentCmdOverrides: { claude: 'C:\\Users\\alice\\.local\\bin\\claude' } },
      {
        platform: 'win32',
        pathEnv: '',
        homeDir: 'C:\\Users\\alice',
        guestWindowsDriveMounts: [],
        fileProbe: createFileProbe(['C:\\Users\\alice\\.local\\bin\\claude.EXE'])
      }
    )

    expect(presence.claude).toEqual({
      state: 'found',
      executablePath: 'C:\\Users\\alice\\.local\\bin\\claude.EXE'
    })
  })

  it('prefers PATHEXT executables over extensionless shims on Windows overrides', async () => {
    const presence = await detectLocalManagedAgentCliPresence(
      claudeTarget,
      { agentCmdOverrides: { claude: '~\\AppData\\Roaming\\npm\\claude' } },
      {
        platform: 'win32',
        pathEnv: '',
        pathExt: '.CMD;.EXE',
        homeDir: 'C:\\Users\\alice',
        guestWindowsDriveMounts: [],
        fileProbe: createFileProbe([
          'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude',
          'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.CMD'
        ])
      }
    )

    expect(presence.claude).toEqual({
      state: 'found',
      executablePath: 'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.CMD'
    })
  })

  it('falls back to the literal extensionless Windows override after PATHEXT variants', async () => {
    const probed: string[] = []
    const presence = await detectLocalManagedAgentCliPresence(
      claudeTarget,
      { agentCmdOverrides: { claude: 'C:\\tools\\claude' } },
      {
        platform: 'win32',
        pathEnv: '',
        pathExt: '.CMD;.EXE',
        homeDir: 'C:\\Users\\alice',
        guestWindowsDriveMounts: [],
        fileProbe: {
          isExecutableFile: async (filePath: string) => {
            probed.push(filePath)
            return filePath === 'C:\\tools\\claude'
          }
        }
      }
    )

    expect(presence.claude).toEqual({ state: 'found', executablePath: 'C:\\tools\\claude' })
    expect(probed).toEqual(['C:\\tools\\claude.CMD', 'C:\\tools\\claude.EXE', 'C:\\tools\\claude'])
  })

  it('keeps explicit Windows extensions and POSIX absolute overrides literal', async () => {
    const winPresence = await detectLocalManagedAgentCliPresence(
      claudeTarget,
      { agentCmdOverrides: { claude: 'C:\\tools\\claude.exe' } },
      {
        platform: 'win32',
        pathEnv: '',
        homeDir: 'C:\\Users\\alice',
        guestWindowsDriveMounts: [],
        fileProbe: createFileProbe(['C:\\tools\\claude.exe'])
      }
    )
    expect(winPresence.claude).toEqual({
      state: 'found',
      executablePath: 'C:\\tools\\claude.exe'
    })

    const posixPresence = await detectLocalManagedAgentCliPresence(
      claudeTarget,
      { agentCmdOverrides: { claude: '~/bin/claude' } },
      {
        platform: 'darwin',
        pathEnv: '',
        homeDir: '/Users/alice',
        guestWindowsDriveMounts: [],
        fileProbe: createFileProbe(['/Users/alice/bin/claude'])
      }
    )
    expect(posixPresence.claude).toEqual({
      state: 'found',
      executablePath: '/Users/alice/bin/claude'
    })
  })

  it('finds a Windows agent CLI in a long-PATH tail directory beyond the child PATH budget', async () => {
    const tailDir = `C:\\tail-agent\\${'b'.repeat(120)}\\bin`
    const longPersisted = [
      ...Array.from(
        { length: 340 },
        (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`
      ),
      tailDir
    ]
    let fittedPath: string | undefined
    const spy = vi
      .spyOn(windowsEnvPath, 'mergePersistedWindowsPathAsync')
      .mockImplementation(async (env) => {
        applyWindowsAppPath(env, longPersisted.join(';'), { platform: 'win32' })
        fittedPath = env.Path ?? env.PATH
      })
    try {
      const presence = await detectLocalManagedAgentCliPresence(claudeTarget, null, {
        platform: 'win32',
        guestWindowsDriveMounts: [],
        fileProbe: createFileProbe([`${tailDir}\\claude.EXE`])
      })
      expect(fittedPath).toBeDefined()
      expect(fittedPath).not.toContain(tailDir)
      expect(presence.claude).toEqual({
        state: 'found',
        executablePath: `${tailDir}\\claude.EXE`
      })
    } finally {
      spy.mockRestore()
    }
  })
})
