import { POSIX_HOOK_ASYNC_FLAG } from './posix-hook-command'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import { escapeRegExp } from './managed-hook-guards'

export const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/
export const DIRECT_POSIX_SHELL_PREFIX = /^(?:\/bin\/sh|sh|bash)[ \t]+/
export const SIMPLE_ENV_ASSIGNMENT =
  /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/
export const WINDOWS_CMD_CODEX_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+--%\s+\/d\s+\/v:off\s+\/c\s+@"([^"\r\n]+)"$/i
export const WINDOWS_CMD_DIRECT_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+\/d\s+\/c\s+([^\s;&|<>\r\n"']+)(?:\s+([A-Za-z0-9_.-]+))?$/i
export const POSIX_WRAPPER_LEADING_PREFIXES = [
  new RegExp(`^${escapeRegExp(POSIX_HOOK_ASYNC_FLAG)}`),
  /^:\s+kairo-agent-hook-form=\d+;\s*/,
  new RegExp(`^${escapeRegExp(HOOK_PARENT_CAPTURE)}`),
  /^\[ -n "\$\{ORCA_PANE_KEY-[^"\r\n]*" \]\s*\|\|\s*exit 0;\s*/
]
