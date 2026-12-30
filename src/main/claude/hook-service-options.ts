import type { AgentHookSource } from '../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookTarget } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { ClaudeCompatibleHookSettings } from './hooks/hook-settings'
import type { ClaudeManagedHookPlan } from './hooks/claude-managed-hook-events'

export type ClaudeHookServiceOptions = {
  agent: AgentHookTarget
  displayName: string
  settings: ClaudeCompatibleHookSettings
  source?: AgentHookSource
  hookPlan?: ClaudeManagedHookPlan
}

export type ClaudeHookInstallOptions = {
  claudeVersion?: string
  /** Leaves out Kairo's PermissionRequest hook, which disables a variable this host uses. */
  skipsPermissionGuard?: boolean
  spoolClaudeToolEvents?: boolean
  shouldContinue?: () => boolean
}

export type ClaudeHookTargetOptions = ClaudeHookInstallOptions & { configDir?: string }
