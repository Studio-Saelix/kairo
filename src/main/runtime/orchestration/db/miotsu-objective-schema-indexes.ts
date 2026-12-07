/** Miotsu-owned tables and the columns its reads filter on, indexed alongside the core schema. */
export const MIOTSU_OBJECTIVE_SCHEMA_INDEXES = [
  ['miotsu_objective_runs', ['execution_owner_id', 'last_status_state', 'last_status_message']],
  ['miotsu_objective_receipts', ['api_origin', 'account']],
  [
    'miotsu_objective_issue_bindings',
    ['api_origin', 'account', 'base_sha', 'conflict_recovery_at', 'retirement', 'transition']
  ],
  ['miotsu_objective_execution_controls', ['api_origin', 'account', 'used_action_keys']],
  ['miotsu_objective_issue_evidence', ['api_origin', 'account']]
] as const
