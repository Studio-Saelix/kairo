import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Guards written by earlier Kairo builds around managed hook commands; kept only so an upgrade
// can recognise and replace them, never so an Orca command matches.
export const NATIVE_HOOK_GUARD = /^(?:if defined KAIRO_AGENT_HOOK|if "%KAIRO_AGENT_HOOK%"=="1")\s+/i

// Fork builds before the native exe wrote this exact guard before the script-path branch.
export const HISTORICAL_KAIRO_HOOK_GUARD =
  /^if\s*\(\s*\$env:KAIRO_AGENT_HOOK\s+-ne\s+'1'\s*\)\s*\{\s*exit\s+0\s*\}\s*;?\s*/i

export const POWERSHELL_TEST_PATH_BRANCH =
  /^if\s*\(\s*Test-Path\s+-LiteralPath\s+'((?:[^']|'')+)'\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*'((?:[^']|'')+)';\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i

export const POWERSHELL_HOME_BRANCH =
  /^(?:\$homePath\s*=\s*\$env:HOME\s+-replace\s+'\^\/\(\[A-Za-z\]\)\/',\s*'\$1:\/';\s*\$scriptPath\s*=\s*Join-Path\s+\$homePath|\$scriptPath\s*=\s*Join-Path\s+\$env:USERPROFILE)\s+'\.kairo\\agent-hooks\\([^'\\]+)';\s*if\s*\(\s*Test-Path\s+-LiteralPath\s+\$scriptPath\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*\$scriptPath;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i

export const NATIVE_EXE_SUFFIX = new RegExp(
  `(?:^|/)agent-hooks/${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME}$`
)
