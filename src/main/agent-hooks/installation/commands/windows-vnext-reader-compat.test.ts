import { describe, expect, it } from 'vitest'
import {
  applyManagedHooks,
  applyManagedStatusLine,
  getStatusLineSlotState,
  removeManagedHooks,
  removeManagedStatusLine
} from '../../../claude/hooks/hook-settings'
import { getClaudeManagedHookPlan } from '../../../claude/hooks/claude-managed-hook-events'
import {
  hasStaleManagedCursorCommand,
  isCursorManagedCommand,
  stripManagedCursorHookEntries
} from '../../../cursor/hook-script'
import {
  bundleHasStaleManagedCommand,
  createAntigravityManagedCommandMatcher,
  removeInstalledConfig
} from '../../../antigravity/hooks-json-bundle'
import {
  definitionHasCurrentCommand,
  definitionHasStaleManagedCommand
} from '../../../copilot/copilot-managed-hook-definitions'
import { applyJcodeManagedHooks, removeJcodeManagedHooks } from '../../../jcode/hook-config'
import {
  applyManagedKiroHooks,
  getKiroManagedCommandMatcher,
  removeManagedKiroHooks
} from '../../../kiro/hook-settings'
import { WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD } from '../scripts/hook-stdin-contract'
import { createManagedCommandMatcher, removeManagedCommands } from './managed-hook-command-matching'
import { buildWindowsGuardedCmdHookCommand } from './windows-guarded-cmd-hook-command'
import {
  buildWindowsNativeHookGuard,
  parseWindowsNativeHookGuard
} from './windows-native-hook-guard-command'
import { wrapRuntimeHomeHookCommand } from './runtime-home-hook-command'
import { wrapWindowsPowerShellEncodedCommand } from './windows-powershell-hook-launcher'

const PS_EXE = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const PANE_CMD = 'if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE'

const encodePs = (script: string, prefix = ''): string =>
  `${prefix}${PS_EXE} -NoProfile -EncodedCommand ${Buffer.from(`$ProgressPreference='SilentlyContinue'; ${script}`, 'utf16le').toString('base64')}`

const psPane = (fallback?: string): string =>
  `if (-not ($env:ORCA_PANE_KEY -or $env:ORCA_AGENT_PANE)) { ${fallback ? `Write-Output '${fallback}'; ` : ''}exit 0 }; `

const psBody = (
  target: string,
  opts: { arg?: string; env?: string; fallback?: string; drain?: boolean } = {}
): string =>
  `${psPane(opts.fallback)}try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; ${opts.env ?? ''}if (Test-Path -LiteralPath '${target}' -PathType Leaf) { & '${target}'${opts.arg ? ` '${opts.arg}'` : ''}; exit $LASTEXITCODE }; ${opts.fallback ? `Write-Output '${opts.fallback}'; ` : ''}${opts.drain ? `${WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD}; [Console]::In.ReadToEnd() | Out-Null; ` : ''}exit 0`

describe('v-next Windows pane-guarded hook command reader compatibility', () => {
  it('recognizes, replaces without duplicating, and removes every v-next Windows form across all agents', () => {
    const devHooks = 'C:\\Users\\dev\\.kairo\\agent-hooks'
    const spHooks = 'C:\\Users\\Alice Smith\\.kairo\\agent-hooks'
    const uniHooks = 'C:\\Users\\李\\.kairo\\agent-hooks'
    const pctHooks = 'C:\\Users\\B %B\\.kairo\\agent-hooks'
    const userHook = { type: 'command' as const, command: 'echo user-hook', timeout: 10 }

    // 1. Guarded cmd forms (unquoted caret, quoted, shell-neutral, argv, cmd-inline) + #65488 caret.
    const cmdCases: [string, string][] = [
      [
        'antigravity-pre-tool-use.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c (${PANE_CMD} exit 0) ^& if exist ${devHooks}\\kairo-antigravity-pre-tool-use.cmd (call ${devHooks}\\kairo-antigravity-pre-tool-use.cmd 2^>nul ^|^| exit /b 0)`
      ],
      [
        'antigravity-stop.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c (${PANE_CMD} (echo {}^& exit 0)) ^& if exist ${devHooks}\\kairo-antigravity-stop.cmd (call ${devHooks}\\kairo-antigravity-stop.cmd 2^>nul ^|^| exit /b 0) else (echo {})`
      ],
      [
        'antigravity-stop.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c if exist ${devHooks}\\kairo-antigravity-stop.cmd (call ${devHooks}\\kairo-antigravity-stop.cmd 2^>nul ^|^| exit /b 0) else (echo {})`
      ],
      [
        'antigravity-tui-state.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-antigravity-tui-state.cmd (call ${devHooks}\\kairo-antigravity-tui-state.cmd 2>nul || exit /b 0)"`
      ],
      [
        'copilot-hook.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} (echo {}& exit 0)) & if exist ${devHooks}\\kairo-copilot-hook.cmd (call ${devHooks}\\kairo-copilot-hook.cmd SessionStart 2>nul || exit /b 0) else (echo {})"`
      ],
      [
        'gemini-hook.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} (echo {}& exit 0)) & if exist ${devHooks}\\kairo-gemini-hook.cmd (call ${devHooks}\\kairo-gemini-hook.cmd 2>nul || exit /b 0) else (echo {})"`
      ],
      [
        'grok-hook.cmd',
        `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-grok-hook.cmd (call ${devHooks}\\kairo-grok-hook.cmd 2>nul || exit /b 0)"`
      ],
      [
        'codebuddy-hook.cmd',
        `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} (echo {}& exit 0)) & if exist ${devHooks}\\kairo-codebuddy-hook.cmd (call ${devHooks}\\kairo-codebuddy-hook.cmd 2>nul || exit /b 0) else (echo {})"`
      ],
      [
        'claude-hook.cmd',
        `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} (echo {}& exit 0)) & if exist ${devHooks}\\kairo-agent-hook.exe (call ${devHooks}\\kairo-agent-hook.exe claude 2>nul || exit /b 0) else (echo {})"`
      ],
      [
        'claude-hook.cmd',
        `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} (echo {}& exit 0)) & if exist ${devHooks}\\kairo-claude-hook.cmd (call ${devHooks}\\kairo-claude-hook.cmd 2>nul || exit /b 0) else (echo {})"`
      ],
      [
        'claude-statusline.cmd',
        `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-claude-statusline.cmd (call ${devHooks}\\kairo-claude-statusline.cmd 2>nul || exit /b 0)"`
      ],
      [
        'jcode-hook.cmd',
        `'C:\\Windows\\System32\\cmd.exe' /d /v:off /c (${PANE_CMD} exit 0) & if exist '${spHooks}\\kairo-jcode-hook.cmd' (call '${spHooks}\\kairo-jcode-hook.cmd' 2>nul || exit /b 0)`
      ],
      [
        'jcode-hook.cmd',
        `'C:\\Windows\\System32\\cmd.exe' /d /v:off /c (${PANE_CMD} exit 0) & if exist '${uniHooks}\\kairo-jcode-hook.cmd' (call '${uniHooks}\\kairo-jcode-hook.cmd' 2>nul || exit /b 0)`
      ],
      [
        'cursor-before-submit-prompt-hook.cmd',
        `(${PANE_CMD} (echo {"continue":true}& exit 0)) & if exist ${devHooks}\\kairo-cursor-before-submit-prompt-hook.cmd (call ${devHooks}\\kairo-cursor-before-submit-prompt-hook.cmd 2>nul || exit /b 0) else (echo {"continue":true})`
      ],
      [
        'cursor-hook.cmd',
        `(${PANE_CMD} (echo {}& exit 0)) & if exist ${devHooks}\\kairo-cursor-hook.cmd (call ${devHooks}\\kairo-cursor-hook.cmd 2>nul || exit /b 0) else (echo {})`
      ],
      [
        'kiro-hook.cmd',
        `(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-kiro-hook.cmd (call ${devHooks}\\kairo-kiro-hook.cmd 2>nul || exit /b 0)`
      ],
      [
        'kimi-hook.cmd',
        `(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-kimi-hook.cmd (call ${devHooks}\\kairo-kimi-hook.cmd 2>nul || exit /b 0)`
      ],
      [
        'droid-hook.cmd',
        `(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-droid-hook.cmd (call ${devHooks}\\kairo-droid-hook.cmd 2>nul || exit /b 0)`
      ],
      [
        'command-code-hook.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-command-code-hook.cmd (call ${devHooks}\\kairo-command-code-hook.cmd 2>nul || exit /b 0)"`
      ],
      [
        'devin-hook.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-devin-hook.cmd (call ${devHooks}\\kairo-devin-hook.cmd 2>nul || exit /b 0)"`
      ],
      [
        'dsh-hook.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-dsh-hook.cmd (call ${devHooks}\\kairo-dsh-hook.cmd 2>nul || exit /b 0)"`
      ],
      [
        'muse-hook.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-muse-hook.cmd (call ${devHooks}\\kairo-muse-hook.cmd 2>nul || exit /b 0)"`
      ],
      [
        'zcode-hook.cmd',
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-zcode-hook.cmd (call ${devHooks}\\kairo-zcode-hook.cmd 2>nul || exit /b 0)"`
      ]
    ]
    for (const [script, cmd] of cmdCases) {
      const m = createManagedCommandMatcher(script)
      expect(m(cmd), script).toBe(true)
      expect(removeManagedCommands([{ command: cmd }, userHook], m), script).toEqual([userHook])
    }

    // 2. Encoded PowerShell forms (pane-guarded, inline-prefixed, and Claude B %B native exe).
    const cursorSpPrompt = encodePs(
      `${psPane('{"continue":true}')}try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; [Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding; $env:ORCA_CURSOR_HOOK_RESPONSE = '{"continue":true}'; if (Test-Path -LiteralPath '${spHooks}\\kairo-cursor-hook.cmd' -PathType Leaf) { & '${spHooks}\\kairo-cursor-hook.cmd'; exit $LASTEXITCODE }; Write-Output '{"continue":true}'; exit 0`,
      `(${PANE_CMD} (echo {"continue":true}& exit 0)) & `
    )
    const cursorSpStop = encodePs(
      `${psPane('{}')}try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; [Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding; $env:ORCA_CURSOR_HOOK_RESPONSE = '{}'; if (Test-Path -LiteralPath '${spHooks}\\kairo-cursor-hook.cmd' -PathType Leaf) { & '${spHooks}\\kairo-cursor-hook.cmd'; exit $LASTEXITCODE }; Write-Output '{}'; exit 0`,
      `(${PANE_CMD} (echo {}& exit 0)) & `
    )
    const psCases: [string, string][] = [
      ['cursor-hook.cmd', cursorSpPrompt],
      ['cursor-hook.cmd', cursorSpStop],
      [
        'kiro-hook.cmd',
        encodePs(psBody(`${spHooks}\\kairo-kiro-hook.cmd`), `(${PANE_CMD} exit 0) & `)
      ],
      [
        'kimi-hook.cmd',
        encodePs(psBody(`${spHooks}\\kairo-kimi-hook.cmd`), `(${PANE_CMD} exit 0) & `)
      ],
      [
        'droid-hook.cmd',
        encodePs(psBody(`${spHooks}\\kairo-droid-hook.cmd`), `(${PANE_CMD} exit 0) & `)
      ],
      [
        'copilot-hook.cmd',
        encodePs(
          psBody(`${spHooks}\\kairo-copilot-hook.cmd`, {
            env: "$env:ORCA_COPILOT_HOOK_EVENT = 'SessionStart'; ",
            fallback: '{}'
          })
        )
      ],
      [
        'antigravity-stop.cmd',
        encodePs(psBody(`${spHooks}\\kairo-antigravity-stop.cmd`, { fallback: '{"decision":""}' }))
      ],
      [
        'gemini-hook.cmd',
        encodePs(psBody(`${spHooks}\\kairo-gemini-hook.cmd`, { fallback: '{}' }))
      ],
      ['grok-hook.cmd', encodePs(psBody(`${spHooks}\\kairo-grok-hook.cmd`))],
      ['jcode-hook.cmd', encodePs(psBody(`${pctHooks}\\kairo-jcode-hook.cmd`))],
      [
        'claude-hook.cmd',
        encodePs(
          psBody(`${pctHooks}\\kairo-agent-hook.exe`, {
            arg: 'claude',
            fallback: '{}',
            drain: true
          })
        )
      ]
    ]
    for (const [script, cmd] of psCases) {
      const m = createManagedCommandMatcher(script)
      expect(m(cmd), script).toBe(true)
      expect(removeManagedCommands([{ command: cmd }, userHook], m), script).toEqual([userHook])
    }

    // 3. Unencoded PowerShell for Qwen Code, Qoder, and Qoder CN.
    for (const script of ['qwen-code-hook.cmd', 'qoder-hook.cmd', 'qoder-cn-hook.cmd']) {
      const unencoded = `${psPane('{}')}$scriptPath = Join-Path $env:USERPROFILE '.kairo\\agent-hooks\\kairo-${script}'; if (Test-Path -LiteralPath $scriptPath -PathType Leaf) { & $scriptPath; exit $LASTEXITCODE }; Write-Output '{}'; exit 0`
      const m = createManagedCommandMatcher(script)
      expect(m(unencoded), script).toBe(true)
      expect(
        removeManagedCommands(
          [{ hooks: [{ type: 'command', command: unencoded, shell: 'powershell' }, userHook] }],
          m
        ),
        script
      ).toEqual([{ hooks: [userHook] }])
    }

    // 4. Claude native-exe exec form (including drive-root / spaced / Unicode SystemRoot).
    const vNextNative = (sysRoot: string, exePath: string) => ({
      type: 'command' as const,
      command: `${sysRoot.replace(/\\$/, '')}\\System32\\cmd.exe`,
      args: [
        '/d',
        '/v:off',
        '/c',
        ...`(${PANE_CMD} (echo {}& exit 0)) & if exist`.split(' '),
        exePath,
        '(2>nul',
        exePath,
        'claude',
        ...'|| (echo {}& exit 0)) else (echo {}& exit 0)'.split(' ')
      ],
      timeout: 10
    })
    for (const sr of ['C:\\Windows', 'D:\\', 'D:\\Custom Windows', 'D:\\Fenêtres']) {
      const h = vNextNative(sr, `${spHooks}\\kairo-agent-hook.exe`)
      expect(parseWindowsNativeHookGuard(h.command, h.args)).toEqual({
        exePath: `${spHooks}\\kairo-agent-hook.exe`,
        agent: 'claude'
      })
    }

    // 5. Provider replace (no duplicates) & remove on v-next configs.
    const claudePlan = getClaudeManagedHookPlan('2.1.353')
    const mainClaudeHook = {
      type: 'command' as const,
      command: `${devHooks}\\kairo-claude-hook.cmd`,
      timeout: 10
    }
    const vNextClaudeCfg = {
      hooks: {
        Stop: [
          { hooks: [vNextNative('C:\\Windows', `${spHooks}\\kairo-agent-hook.exe`), userHook] }
        ],
        UserPromptSubmit: [{ hooks: [{ type: 'command' as const, command: cmdCases[8][1] }] }]
      },
      statusLine: { type: 'command' as const, command: cmdCases[10][1] }
    }
    const replacedClaude = applyManagedHooks(
      vNextClaudeCfg,
      () => mainClaudeHook,
      'claude-hook.cmd',
      claudePlan,
      false
    )
    expect(replacedClaude.hooks?.Stop).toEqual([{ hooks: [userHook] }, { hooks: [mainClaudeHook] }])
    expect(replacedClaude.hooks?.UserPromptSubmit).toEqual([
      { hooks: [{ ...mainClaudeHook, async: true }] }
    ])
    expect(getStatusLineSlotState(vNextClaudeCfg, 'claude-statusline.cmd')).toBe('managed')
    expect(
      applyManagedStatusLine(
        vNextClaudeCfg,
        `${devHooks}\\kairo-claude-statusline.cmd`,
        'claude-statusline.cmd'
      ).statusLine
    ).toEqual({ type: 'command', command: `${devHooks}\\kairo-claude-statusline.cmd` })
    expect(
      removeManagedStatusLine(vNextClaudeCfg, 'claude-statusline.cmd').config.statusLine
    ).toBeUndefined()
    expect(removeManagedHooks(vNextClaudeCfg, 'claude-hook.cmd').config.hooks).toEqual({
      Stop: [{ hooks: [userHook] }]
    })

    // Cursor replace/remove (both plain cmd-inline and spaced encoded).
    const cursorHooks = {
      beforeSubmitPrompt: [{ command: cmdCases[13][1] }, { command: cursorSpPrompt }, userHook],
      stop: [{ command: cmdCases[14][1] }, { command: cursorSpStop }]
    }
    expect(isCursorManagedCommand(cmdCases[13][1]) && isCursorManagedCommand(cursorSpPrompt)).toBe(
      true
    )
    expect(
      hasStaleManagedCursorCommand(cursorHooks, new Map([['beforeSubmitPrompt', 'main-cmd']]))
    ).toBe(true)
    expect(stripManagedCursorHookEntries(cursorHooks)).toBe(true)
    expect(cursorHooks).toEqual({ beforeSubmitPrompt: [userHook] })

    // Copilot stale check + Kiro V2/V3 replace & remove + JCode replace & remove.
    expect(
      definitionHasStaleManagedCommand(
        { powershell: cmdCases[4][1] },
        'main-copilot',
        createManagedCommandMatcher('copilot-hook.cmd')
      )
    ).toBe(true)
    const kiroV3 = {
      hooks: [
        {
          name: 'kairo-agent-status-agentSpawn',
          trigger: 'agentSpawn',
          action: { type: 'command', command: cmdCases[15][1] }
        },
        { name: 'user', trigger: 'agentSpawn', action: { type: 'command', command: 'echo user' } }
      ]
    }
    const kiroReplaced = applyManagedKiroHooks(kiroV3, 'main-kiro', getKiroManagedCommandMatcher())
    expect(
      Array.isArray(kiroReplaced.hooks) &&
        kiroReplaced.hooks.filter(
          (e) => typeof e === 'object' && e !== null && 'trigger' in e && e.trigger === 'agentSpawn'
        ).length
    ).toBe(2)
    expect(removeManagedKiroHooks(kiroV3, getKiroManagedCommandMatcher()).hooks).toEqual([
      kiroV3.hooks[1]
    ])

    const jcodeSrc = `[hooks]\npre_tool = ["echo user", "${cmdCases[11][1].replaceAll('\\', '\\\\')}"]\n`
    const jcodeReplaced = applyJcodeManagedHooks(
      jcodeSrc,
      ['pre_tool'],
      'main-jcode',
      'jcode-hook.cmd'
    )
    expect(jcodeReplaced.content).toContain('"main-jcode"')
    expect(jcodeReplaced.content).not.toContain('ORCA_PANE_KEY')
    expect(removeJcodeManagedHooks(jcodeSrc, 'jcode-hook.cmd').content).toContain('"echo user"')
    expect(removeJcodeManagedHooks(jcodeSrc, 'jcode-hook.cmd').content).not.toContain(
      'ORCA_PANE_KEY'
    )

    // 6. Runtime-home v-next Windows pane guard (and main emitters remain unchanged).
    const mainRt = wrapRuntimeHomeHookCommand('kairo-claude-hook', { neutralJsonWhenMissing: true })
    const vNextRt = mainRt.replace(
      'msys*|cygwin*|win32*) if [ -f ',
      'msys*|cygwin*|win32*) if [ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] && [ -f '
    )
    const vNextStatusRt = wrapRuntimeHomeHookCommand('kairo-claude-statusline')
      .replace(
        'msys*|cygwin*|win32*) if [ -f ',
        'msys*|cygwin*|win32*) if [ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] && [ -f '
      )
      .replaceAll(
        'if [ -z "${ORCA_AGENT_HOOK_PORT-}" ] || [ -z "${ORCA_AGENT_HOOK_TOKEN-}" ]; then exit 0; fi; cat >/dev/null 2>&1 || :',
        ':'
      )
    expect(createManagedCommandMatcher('claude-hook.cmd')(vNextRt)).toBe(true)
    expect(createManagedCommandMatcher('claude-statusline.cmd')(vNextStatusRt)).toBe(true)
    expect(mainRt).not.toContain('msys*|cygwin*|win32*) if [ -n "${ORCA_PANE_KEY-}')
    expect(
      buildWindowsGuardedCmdHookCommand(`${devHooks}\\kairo-antigravity-stop.cmd`, {
        env: { SystemRoot: 'C:\\Windows' }
      })
    ).not.toContain('ORCA_PANE_KEY')
    // Drive-root SystemRoot (D:\ -> D:/System32/WindowsPowerShell/v1.0/powershell.exe) encoded fallbacks.
    const driveRootPs = encodePs(
      psBody(`${spHooks}\\kairo-claude-hook.cmd`, { fallback: '{}', drain: true })
    ).replace('C:/Windows/System32/', 'D:/System32/')
    const driveRootCfg = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command' as const, command: driveRootPs }, userHook] }]
      }
    }
    expect(createManagedCommandMatcher('claude-hook.cmd')(driveRootPs)).toBe(true)
    expect(
      applyManagedHooks(driveRootCfg, () => mainClaudeHook, 'claude-hook.cmd', claudePlan, false)
        .hooks?.Stop
    ).toEqual([{ hooks: [userHook] }, { hooks: [mainClaudeHook] }])
    expect(
      isCursorManagedCommand(cursorSpPrompt.replace('C:/Windows/System32/', 'D:/System32/'))
    ).toBe(true)

    expect(
      buildWindowsNativeHookGuard(`${devHooks}\\kairo-agent-hook.exe`, 'claude', {
        SystemRoot: 'C:\\Windows'
      })?.args
    ).not.toContain('ORCA_PANE_KEY')
    expect(
      Buffer.from(
        wrapWindowsPowerShellEncodedCommand('exit 0').split('-EncodedCommand ')[1],
        'base64'
      ).toString('utf16le')
    ).not.toContain('ORCA_PANE_KEY')
  })

  it('preserves user-edited v-next lookalikes and stays linear on malformed inputs', () => {
    const devHooks = 'C:\\Users\\dev\\.kairo\\agent-hooks'
    const spHooks = 'C:\\Users\\Alice Smith\\.kairo\\agent-hooks'
    const mClaude = createManagedCommandMatcher('claude-hook.cmd')
    const mCursor = isCursorManagedCommand
    const mGrok = createManagedCommandMatcher('grok-hook.cmd')
    const mAgyStop = createManagedCommandMatcher('antigravity-stop.cmd')
    const mCopilot = createManagedCommandMatcher('copilot-hook.cmd')

    const cursorSpPrompt = encodePs(
      `${psPane('{"continue":true}')}try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; [Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding; $env:ORCA_CURSOR_HOOK_RESPONSE = '{"continue":true}'; if (Test-Path -LiteralPath '${spHooks}\\kairo-cursor-hook.cmd' -PathType Leaf) { & '${spHooks}\\kairo-cursor-hook.cmd'; exit $LASTEXITCODE }; Write-Output '{"continue":true}'; exit 0`,
      `(${PANE_CMD} (echo {"continue":true}& exit 0)) & `
    )
    const editEnc = (cmd: string, a: string, b: string) =>
      cmd.replace(/([A-Za-z0-9+/=]+)$/, (x) =>
        Buffer.from(Buffer.from(x, 'base64').toString('utf16le').replace(a, b), 'utf16le').toString(
          'base64'
        )
      )
    expect(
      [
        cursorSpPrompt.replace('echo {"continue":true}', 'echo {}'),
        cursorSpPrompt.slice(cursorSpPrompt.indexOf(PS_EXE)),
        editEnc(cursorSpPrompt, psPane('{"continue":true}'), ''),
        editEnc(cursorSpPrompt, 'RESPONSE = \'{"continue":true}\'', "RESPONSE = '{}'"),
        editEnc(cursorSpPrompt, '$env:ORCA_CURSOR_HOOK_RESPONSE = \'{"continue":true}\'; ', ''),
        editEnc(
          cursorSpPrompt,
          'LASTEXITCODE }; Write-Output \'{"continue":true}\'',
          "LASTEXITCODE }; Write-Output '{}'"
        )
      ].some(mCursor)
    ).toBe(false)

    // Guarded Antigravity rejects injected ORCA_ANTIGRAVITY_EVENT; unguarded pwsh native exe stays user-owned.
    const agyEdited = encodePs(
      psBody(`${spHooks}\\kairo-antigravity-stop.cmd`, {
        env: "$env:ORCA_ANTIGRAVITY_EVENT = 'Mine'; ",
        fallback: '{"decision":""}'
      })
    )
    const unguardedPwshNative = encodePs(
      `try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; if (Test-Path -LiteralPath '${spHooks}\\kairo-agent-hook.exe' -PathType Leaf) { & '${spHooks}\\kairo-agent-hook.exe' 'claude'; exit $LASTEXITCODE }; Write-Output '{}'; exit 0`
    ).replace(PS_EXE, 'C:/Tools/pwsh.exe')
    const envBeforePanePayload = `$env:ORCA_COPILOT_HOOK_EVENT = 'Stop'; ${psPane('{}')}if (Test-Path -LiteralPath '${spHooks}\\kairo-copilot-hook.cmd' -PathType Leaf) { & '${spHooks}\\kairo-copilot-hook.cmd' 'Stop'; exit $LASTEXITCODE }; Write-Output '{}'; exit 0`
    expect(mAgyStop(agyEdited)).toBe(false)
    expect(mClaude(unguardedPwshNative)).toBe(false)
    expect(mCopilot(encodePs(envBeforePanePayload))).toBe(false)
    expect(mCopilot(encodePs(envBeforePanePayload).replace(PS_EXE, 'C:/Tools/pwsh.exe'))).toBe(
      false
    )

    expect(
      mGrok(
        `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-grok-hook.cmd (call ${devHooks}\\kairo-grok-hook.cmd mine 2>nul || exit /b 0)"`
      )
    ).toBe(false)

    // Sibling args on direct keys, nested Claude hooks, Copilot/Cursor status checks, statusLine, and Kiro V3 stay preserved.
    const driveRootPs = (script: string) =>
      encodePs(script).replace(PS_EXE, 'D:/System32/WindowsPowerShell/v1.0/powershell.exe')
    const copilotDriveStop = driveRootPs(
      psBody(`${spHooks}\\kairo-copilot-hook.cmd`, { arg: 'Stop', fallback: '{}' })
    )
    const copilotCurrentStop = `C:\\Windows\\System32\\cmd.exe /d /c ${devHooks}\\kairo-copilot-hook.cmd Stop`
    const rawNonArrayArgs: { command: string; args?: string[] } = JSON.parse(
      JSON.stringify({ command: copilotDriveStop, args: 'mine' })
    )
    expect(
      removeManagedCommands(
        [
          { powershell: copilotDriveStop, args: ['mine'] },
          { bash: copilotDriveStop, args: ['mine'] },
          rawNonArrayArgs
        ],
        mCopilot
      )
    ).toHaveLength(3)
    expect(
      definitionHasStaleManagedCommand(
        { powershell: copilotDriveStop, args: ['mine'] },
        copilotCurrentStop,
        mCopilot
      )
    ).toBe(false)
    expect(
      definitionHasStaleManagedCommand(
        { bash: copilotDriveStop, args: ['mine'] },
        copilotCurrentStop,
        mCopilot
      )
    ).toBe(false)
    expect(
      definitionHasStaleManagedCommand(
        { powershell: copilotDriveStop },
        copilotCurrentStop,
        mCopilot
      )
    ).toBe(true)
    expect(
      definitionHasCurrentCommand(
        { powershell: copilotCurrentStop, args: ['mine'] },
        copilotCurrentStop
      )
    ).toBe(false)
    expect(
      definitionHasCurrentCommand({ powershell: copilotCurrentStop }, copilotCurrentStop)
    ).toBe(true)
    expect(
      hasStaleManagedCursorCommand(
        { stop: [{ command: cursorSpPrompt, args: ['mine'] }] },
        new Map([['stop', 'C:\\current']])
      )
    ).toBe(false)
    const agyAltCmd = driveRootPs(
      psBody(`${spHooks}\\kairo-antigravity-stop.cmd`, { fallback: '{"decision":""}' })
    )
    const agyAltBundle = {
      PostAgent: [
        { bash: agyAltCmd, args: ['mine'] },
        { bash: agyAltCmd, Args: ['mine'] }
      ]
    }
    expect(
      bundleHasStaleManagedCommand(
        agyAltBundle,
        createAntigravityManagedCommandMatcher(),
        new Set(['C:\\current'])
      )
    ).toBe(false)
    const agyAltConfig = {
      'kairo-status': {
        PostAgent: [
          { bash: agyAltCmd, args: ['mine'] },
          { bash: agyAltCmd, Args: ['mine'] },
          { bash: agyAltCmd }
        ]
      }
    }
    expect(removeInstalledConfig(agyAltConfig)).toBe(true)
    expect(agyAltConfig['kairo-status'].PostAgent).toEqual([
      { bash: agyAltCmd, args: ['mine'] },
      { bash: agyAltCmd, Args: ['mine'] }
    ])

    const nestedStringArgsHook: { type: 'command'; command: string; args?: string[] } = JSON.parse(
      JSON.stringify({
        type: 'command',
        command: driveRootPs(psBody(`${spHooks}\\kairo-claude-hook.cmd`, { fallback: '{}' })),
        args: 'mine'
      })
    )
    const claudeNestedConfig = {
      hooks: {
        Stop: [
          { hooks: [nestedStringArgsHook, { type: 'command' as const, command: 'echo user' }] }
        ]
      }
    }
    expect(removeManagedHooks(claudeNestedConfig, 'claude-hook.cmd').changed).toBe(false)
    const claudeApplied = applyManagedHooks(
      claudeNestedConfig,
      () => ({ type: 'command', command: `${devHooks}\\kairo-claude-hook.cmd` }),
      'claude-hook.cmd',
      getClaudeManagedHookPlan('2.1.353'),
      false
    )
    expect(claudeApplied.hooks?.Stop?.[0]?.hooks).toEqual([
      nestedStringArgsHook,
      { type: 'command', command: 'echo user' }
    ])
    const statusWithArgs = {
      statusLine: {
        type: 'command',
        command: `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-claude-statusline.cmd (call ${devHooks}\\kairo-claude-statusline.cmd 2>nul || exit /b 0)"`,
        args: ['mine']
      }
    }
    expect(getStatusLineSlotState(statusWithArgs, 'claude-statusline.cmd')).toBe('user')
    expect(removeManagedStatusLine(statusWithArgs, 'claude-statusline.cmd').changed).toBe(false)
    const kiroWithArgs = {
      hooks: [
        {
          name: 'kairo-agent-status-agentSpawn',
          trigger: 'agentSpawn',
          action: {
            type: 'command',
            command: `(${PANE_CMD} exit 0) & if exist ${devHooks}\\kairo-kiro-hook.cmd (call ${devHooks}\\kairo-kiro-hook.cmd 2>nul || exit /b 0)`,
            args: ['mine']
          }
        }
      ]
    }
    expect(removeManagedKiroHooks(kiroWithArgs, getKiroManagedCommandMatcher())).toEqual(
      kiroWithArgs
    )
    const extExe = [{ command: 'C:\\Tools\\agent-hooks\\orca-agent-hook.exe', args: ['claude'] }]
    expect(removeManagedCommands(extExe, mClaude)).toHaveLength(1)
    const badNat = `/d /v:off /c 2>nul ${devHooks}\\kairo-agent-hook.exe claude || (echo {}& exit 0)`
    expect(parseWindowsNativeHookGuard('X:\\Tools\\cmd.exe', badNat.split(' '))).toBeNull()

    // Cmd-wrapped encoded PowerShell forms (shell-neutral, quoted, argv, unquoted) and Copilot event/arg parity.
    const copEnv = "$env:ORCA_COPILOT_HOOK_EVENT = 'Stop'; "
    const copB = (env: string, arg?: string) =>
      psBody(`${spHooks}\\kairo-copilot-hook.cmd`, { env, arg, fallback: '{}' })
    const psSn = psBody(`${spHooks}\\kairo-claude-hook.cmd`, { fallback: '{}' })
    const psCop = copB(copEnv, 'Stop')
    const psCopMis = copB(copEnv, 'SessionStart')
    const psCopLeg = copB(copEnv)
    const psCopDup = copB(`${copEnv}${copEnv}`, 'Stop')
    const psJc = psBody('C:\\Users\\B %B\\.kairo\\agent-hooks\\kairo-jcode-hook.cmd')
    const psAgy = psBody(`${spHooks}\\kairo-antigravity-pre-tool-use.cmd`)
    const snWrap = `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} (echo {}& exit 0)) & ${encodePs(psSn)}"`
    const qWrap = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} (echo {}& exit 0)) & ${encodePs(psCop)}"`
    const qWrapMis = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} (echo {}& exit 0)) & ${encodePs(psCopMis)}"`
    const aWrap = `'C:\\Windows\\System32\\cmd.exe' /d /v:off /c (${PANE_CMD} exit 0) & ${encodePs(psJc)}`
    const uWrap = `C:\\Windows\\System32\\cmd.exe /d /v:off /c (${PANE_CMD} exit 0) ^& ${encodePs(psAgy)}`
    const mJc = createManagedCommandMatcher('jcode-hook.cmd')
    const mAgy = createManagedCommandMatcher('antigravity-pre-tool-use.cmd')
    const okWraps = [
      mClaude(snWrap),
      mCopilot(qWrap),
      mCopilot(encodePs(psCopLeg)),
      mJc(aWrap),
      mAgy(uWrap)
    ]
    expect(okWraps.every(Boolean)).toBe(true)
    expect([qWrapMis, encodePs(psCopMis), encodePs(psCopDup)].some(mCopilot)).toBe(false)
    const snDr = `D:/System32/cmd.exe /d/v:off/c "(${PANE_CMD} (echo {}& exit 0)) & ${driveRootPs(psSn)}"`
    expect(mClaude(snDr)).toBe(true)
    const legacyPs = encodePs(
      `if (Test-Path -LiteralPath '${spHooks}\\kairo-claude-hook.cmd' -PathType Leaf) { & '${spHooks}\\kairo-claude-hook.cmd'; exit $LASTEXITCODE }; Write-Output '{}'; exit 0`
    )
    const badCmdPs = [
      snWrap.replace('C:/Windows', 'D:/Windows'),
      snWrap.replace('(echo {}& exit 0)', 'exit 0'),
      `C:/Windows/System32/cmd.exe /d/v:off/c "(${PANE_CMD} (echo {}& exit 0)) & ${legacyPs}"`
    ]
    expect(badCmdPs.some(mClaude)).toBe(false)
    const curEnv = "$env:ORCA_CURSOR_HOOK_RESPONSE = '{}'; "
    const curPs = encodePs(
      psBody(`${spHooks}\\kairo-cursor-hook.cmd`, { env: curEnv, fallback: '{}' })
    )
    const badCurCmd = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(${PANE_CMD} (echo {}& exit 0)) & ${curPs}"`
    expect(mCursor(badCurCmd)).toBe(false)

    // Edited runtime-home case arms, POSIX operands, empty PS fallback, and malformed elif chains stay preserved.
    const rt = wrapRuntimeHomeHookCommand('kairo-claude-hook', { neutralJsonWhenMissing: true })
    expect(
      [
        rt.replace('case "${HOME-}" in ', 'case "${HOME-}" in /custom) echo user ;; '),
        rt.replace(
          '/bin/sh "${HOME-}/.kairo/agent-hooks/kairo-claude-hook.sh"',
          '/bin/sh "/custom/agent-hooks/claude-hook.sh"'
        ),
        rt.replace(
          '[ -f "${HOME-}/.kairo/agent-hooks/kairo-claude-hook.sh" ]',
          '[ -f "/custom/agent-hooks/claude-hook.sh" ]'
        ),
        `${rt.slice(0, rt.lastIndexOf(' ;; *) ') + 7)}if ${'[ -n "${HOME-}" ]; then /agent-hooks/claude-hook.sh; elif '.repeat(2000)}bad; then bad; fi ;; esac; fi`,
        `${rt.slice(0, rt.indexOf('; else ', rt.indexOf('-EncodedCommand ')) + 7)}${rt.slice(rt.indexOf('; fi; else '))}`
      ].some(mClaude)
    ).toBe(false)
  })
})
