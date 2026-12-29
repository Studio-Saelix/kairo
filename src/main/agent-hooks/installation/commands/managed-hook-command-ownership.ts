import { COPILOT_EVENTS } from '../../../copilot/copilot-managed-hook-definitions'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'
import { escapeRegExp, NATIVE_EXE_SUFFIX, NATIVE_HOOK_GUARD } from './managed-hook-guards'
import {
  POSIX_WRAPPER_LEADING_PREFIXES,
  SHELL_METACHAR_PATTERN,
  DIRECT_POSIX_SHELL_PREFIX,
  SIMPLE_ENV_ASSIGNMENT,
  WINDOWS_CMD_CODEX_LAUNCHER,
  WINDOWS_CMD_DIRECT_LAUNCHER
} from './managed-hook-command-patterns'
import { isOrcaPosixCondition, unquoteSinglePosixToken } from './posix-condition-clauses'
import { parseWindowsGuardedCmdHookCommandDetails } from './windows-guarded-cmd-hook-command'
import { parseOrcaRuntimeHomeCommand } from './runtime-home-hook-command'
import {
  isManagedPowerShellEncodedCommand,
  isManagedPowerShellScript,
  type PowerShellOwnershipDeps
} from './windows-powershell-hook-launcher'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import { escapeRegex } from '#shared/text/regex-escaping'

const COPILOT_EVENT_SET: ReadonlySet<string> = new Set(COPILOT_EVENTS)
const STRICT_KAIRO_NATIVE_EXE = new RegExp(
  `^(?:[A-Za-z]:\\/+|\\/+)(?:[^/\\r\\n]+\\/+)*\\.kairo\\/agent-hooks\\/${escapeRegExp(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)}$`,
  'i'
)

const isAllowedBatchArg = (agent: string, arg: string | undefined): boolean =>
  arg === undefined || (agent === 'copilot' && COPILOT_EVENT_SET.has(arg))

export function isManagedScriptPathValue(
  pathValue: string,
  scriptNames: ReadonlySet<string>
): boolean {
  const normalized = pathValue.replaceAll('\\', '/')
  const match =
    normalized.match(/(?:^|\/)\.kairo\/agent-hooks\/([^/]+)$/) ??
    normalized.match(/(?:^|\/)agent-hooks\/(kairo-[^/]+)$/)
  return match !== null && scriptNames.has(match[1])
}

function isManagedScriptPath(rawPath: string, scriptNames: ReadonlySet<string>): boolean {
  const unquoted = unquoteSinglePosixToken(rawPath)
  return unquoted !== null && isManagedScriptPathValue(unquoted, scriptNames)
}

function isManagedDirectShellCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  exactRawPath?: string
): boolean {
  let rest = command.trim()
  if (rest.startsWith(HOOK_PARENT_CAPTURE)) {
    rest = rest.slice(HOOK_PARENT_CAPTURE.length).trimStart()
  }
  while (SIMPLE_ENV_ASSIGNMENT.test(rest)) {
    rest = rest.replace(SIMPLE_ENV_ASSIGNMENT, '')
  }
  if (rest.endsWith(' || :')) {
    rest = rest.slice(0, -' || :'.length).trimEnd()
  }
  const withoutShell = rest.replace(DIRECT_POSIX_SHELL_PREFIX, '')
  return exactRawPath !== undefined
    ? withoutShell === exactRawPath
    : isManagedScriptPath(withoutShell, scriptNames)
}

function isManagedNativeExecutableCommand(command: string, agentName: string): boolean {
  const trimmed = command.trim().replace(NATIVE_HOOK_GUARD, '')
  if (!trimmed || SHELL_METACHAR_PATTERN.test(trimmed)) {
    return false
  }
  let exeToken: string
  let rest: string
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]
    const closeIdx = trimmed.indexOf(quote, 1)
    if (closeIdx === -1) {
      return false
    }
    exeToken = trimmed.slice(1, closeIdx)
    rest = trimmed.slice(closeIdx + 1)
  } else {
    const splitIdx = trimmed.search(/\s/)
    if (splitIdx === -1) {
      return false
    }
    exeToken = trimmed.slice(0, splitIdx)
    rest = trimmed.slice(splitIdx)
  }
  const normalizedExecutable = exeToken.replaceAll('\\', '/')
  if (
    !NATIVE_EXE_SUFFIX.test(normalizedExecutable) ||
    !/(?:^|\/)\.kairo\/agent-hooks\/kairo-agent-hook\.exe$/i.test(normalizedExecutable)
  ) {
    return false
  }
  const args = rest.trim().split(/\s+/).filter(Boolean)
  if (args.length === 0 || args[0] !== agentName) {
    return false
  }
  return args.length === 1 || (args.length === 2 && /^[A-Za-z0-9_.-]+$/.test(args[1]))
}

function isOrcaPosixFallback(fallback: string): boolean {
  let rest = fallback.trim()
  rest = rest.replace(/^printf[ \t]+'%s\\n'[ \t]+'[^']*'(?:\\''[^']*')*;\s*/, '')
  rest = rest.replace(/^printf[ \t]+'\{\}\\n';\s*/, '')
  if (rest.startsWith(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD)) {
    rest = rest
      .slice(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD.length)
      .trimStart()
      .replace(/^;\s*/, '')
  }
  if (rest.endsWith("; printf '{}\\n'")) {
    rest = rest.slice(0, -"; printf '{}\\n'".length).trimEnd()
  }
  return (
    rest === '' ||
    rest === ':' ||
    rest === 'exit 0' ||
    rest === POSIX_HOOK_STDIN_DRAIN_COMMAND ||
    rest === POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND ||
    rest === POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND ||
    /^cat[ \t]+>\/dev\/null[ \t]+2>&1[ \t]*\|\|[ \t]*:$/.test(rest)
  )
}

function isOrcaRuntimeHomeFallback(fallback: string): boolean {
  const s = fallback.trim()
  const pre = 'case "${OSTYPE-}" in msys*|cygwin*|win32*) '
  const i = s.startsWith(pre) && s.endsWith(' ;; esac') ? s.indexOf(' ;; *) ', pre.length) : -1
  return (
    i !== -1 &&
    isOrcaPosixFallback(s.slice(pre.length, i)) &&
    isOrcaPosixFallback(s.slice(i + 7, -8))
  )
}

function isManagedPosixIfWrapper(
  command: string,
  scriptNames: ReadonlySet<string>,
  exactRawPath?: string
): boolean {
  const trimmed = command.trim()
  if (!trimmed.startsWith('if ') || !trimmed.endsWith('; fi')) {
    return false
  }
  let rest = trimmed.slice('if '.length, -'; fi'.length)
  let isFirst = true
  let hasManagedBranch = false
  while (rest.length > 0) {
    if (!isFirst && rest.startsWith('; else ')) {
      return hasManagedBranch && isOrcaPosixFallback(rest.slice('; else '.length))
    }
    if (!isFirst) {
      if (!rest.startsWith('; elif ')) {
        return false
      }
      rest = rest.slice('; elif '.length)
    }
    isFirst = false
    const thenIdx = rest.indexOf('; then ')
    if (thenIdx === -1) {
      return false
    }
    const condition = rest.slice(0, thenIdx)
    const afterThen = rest.slice(thenIdx + '; then '.length)
    const nextIdx = afterThen.search(/; (?:elif|else) /)
    const body = nextIdx === -1 ? afterThen : afterThen.slice(0, nextIdx)
    const pathMatches =
      exactRawPath !== undefined
        ? (path: string) => path === exactRawPath
        : (path: string) => isManagedScriptPath(path, scriptNames)
    if (
      !isOrcaPosixCondition(condition, pathMatches) ||
      !isManagedDirectShellCommand(body, scriptNames, exactRawPath)
    ) {
      return false
    }
    hasManagedBranch = true
    rest = nextIdx === -1 ? '' : afterThen.slice(nextIdx)
  }
  return hasManagedBranch
}

function isManagedPosixWrapperCommand(command: string, deps: PowerShellOwnershipDeps): boolean {
  let rest = command.trim()
  if (rest.startsWith('/bin/sh -c ')) {
    const unwrapped = unquoteSinglePosixToken(rest.slice('/bin/sh -c '.length))
    if (!unwrapped) {
      return false
    }
    rest = unwrapped.trim()
  }
  for (const prefix of POSIX_WRAPPER_LEADING_PREFIXES) {
    rest = rest.replace(prefix, '')
  }
  const runtimeHome = parseOrcaRuntimeHomeCommand(rest)
  if (runtimeHome) {
    const [missing, winScript, psInv, psFb, winFb, posix, scriptBase] = runtimeHome
    const exactPosixOperand = `"\${HOME-}/.kairo/agent-hooks/${scriptBase}.sh"`
    return (
      isOrcaRuntimeHomeFallback(missing) &&
      isManagedScriptPath(winScript, deps.scriptNames) &&
      isManagedPowerShellEncodedCommand(psInv, deps) &&
      isOrcaPosixFallback(psFb) &&
      isOrcaPosixFallback(winFb) &&
      isManagedPosixIfWrapper(posix, deps.scriptNames, exactPosixOperand)
    )
  }
  return isManagedPosixIfWrapper(rest, deps.scriptNames)
}

function isManagedWindowsCmdCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  agentName: string
): boolean {
  const trimmed = command.trim()
  const guarded = parseWindowsGuardedCmdHookCommandDetails(trimmed)
  if (guarded !== null) {
    if (STRICT_KAIRO_NATIVE_EXE.test(guarded.scriptPath.replaceAll('\\', '/'))) {
      return guarded.args.length === 1 && guarded.args[0] === agentName
    }
    return (
      isManagedScriptPathValue(guarded.scriptPath, scriptNames) &&
      guarded.args.length <= 1 &&
      isAllowedBatchArg(agentName, guarded.args[0])
    )
  }
  const codexMatch = trimmed.match(WINDOWS_CMD_CODEX_LAUNCHER)
  if (codexMatch) {
    return isManagedScriptPathValue(codexMatch[1], scriptNames)
  }
  const directMatch = trimmed.match(WINDOWS_CMD_DIRECT_LAUNCHER)
  return (
    directMatch !== null &&
    isManagedScriptPathValue(directMatch[1], scriptNames) &&
    isAllowedBatchArg(agentName, directMatch[2])
  )
}

/** True only when Kairo owns the entire command string, never for composite user commands. */
export function isOwnedManagedHookCommand(
  command: string,
  scriptNames: ReadonlySet<string>,
  agentName: string
): boolean {
  const deps: PowerShellOwnershipDeps = {
    scriptNames,
    agentName,
    nativeExeSuffix: NATIVE_EXE_SUFFIX,
    isManagedScriptPathValue,
    isAllowedBatchArg
  }
  return (
    isManagedDirectShellCommand(command, scriptNames) ||
    isManagedNativeExecutableCommand(command, agentName) ||
    isManagedWindowsCmdCommand(command, scriptNames, agentName) ||
    isManagedPowerShellEncodedCommand(command, deps) ||
    // `shell: 'powershell'` entries carry the script unencoded.
    isManagedPowerShellScript(command, deps) ||
    isManagedPosixWrapperCommand(command, deps)
  )
}
