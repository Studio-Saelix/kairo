import { POSIX_HOOK_ASYNC_FLAG } from './posix-hook-command'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import { escapeRegExp } from './managed-hook-guards'

export const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/
export const DIRECT_POSIX_SHELL_PREFIX = /^(?:\/bin\/sh|sh|bash)[ \t]+/
export const SIMPLE_ENV_ASSIGNMENT =
  /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/
export const POWERSHELL_ENCODED_COMMAND =
  /^(?:if\s+defined\s+ORCA_PANE_KEY\s+)?(?:"(?:[^"\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"|'(?:[^'\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?'|[A-Za-z]:[\\/][^;&|<>\r\n"']*[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe|(?:[^\s;&|<>\r\n"']*[\\/])?(?:powershell|pwsh)(?:\.exe)?)(?:\s+-[A-Za-z]+(?:\s+[A-Za-z]+)?)*\s+-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i
export const POWERSHELL_PROGRESS_PREFIX = /^\$ProgressPreference\s*=\s*'SilentlyContinue';\s*/i
export const POWERSHELL_POLICY_PREFIX =
  /^(?:try\s*\{\s*Set-ExecutionPolicy\s+-Scope\s+Process\s+-ExecutionPolicy\s+Bypass\s+-Force\s+-ErrorAction\s+SilentlyContinue\s*\}\s*catch\s*\{\s*\};\s*|\$env:PSExecutionPolicyPreference\s*=\s*'Bypass';\s*)/i
export const POWERSHELL_UTF8_PREFIX =
  /^\[Console\]::InputEncoding\s*=\s*New-Object\s+System\.Text\.UTF8Encoding;\s*\$OutputEncoding\s*=\s*\[Console\]::InputEncoding;\s*/i
export const WINDOWS_CMD_CODEX_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+--%\s+\/d\s+\/v:off\s+\/c\s+@"([^"\r\n]+)"$/i
export const WINDOWS_CMD_DIRECT_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+\/d\s+\/c\s+([^\s;&|<>\r\n"']+)(?:\s+([A-Za-z0-9_.-]+))?$/i
export const POWERSHELL_ENV_ASSIGNMENT = /^\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*'(?:[^']|'')*';\s*/i
export const POSIX_WRAPPER_LEADING_PREFIXES = [
  new RegExp(`^${escapeRegExp(POSIX_HOOK_ASYNC_FLAG)}`),
  /^:\s+kairo-agent-hook-form=\d+;\s*/,
  new RegExp(`^${escapeRegExp(HOOK_PARENT_CAPTURE)}`),
  /^\[ -n "\$\{ORCA_PANE_KEY-[^"\r\n]*" \]\s*\|\|\s*exit 0;\s*/
]
