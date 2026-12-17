import type { AgentHookSource } from '../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { ClaudeCompatibleHookSettings } from './hooks/hook-settings'
import type { ClaudeManagedHookPlan } from './hooks/claude-managed-hook-events'

export type ClaudeHookServiceOptions = {
  agent: AgentHookInstallStatus['agent']
  displayName: string
  settings: ClaudeCompatibleHookSettings
  source?: AgentHookSource
  hookPlan?: ClaudeManagedHookPlan
}

export type ClaudeHookInstallOptions = {
  claudeVersion?: string
  spoolClaudeToolEvents?: boolean
}

export type ClaudeHookTargetOptions = ClaudeHookInstallOptions & {
  configDir?: string
}
