import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const SELECTION_FLAGS = [...GLOBAL_FLAGS, 'installation', 'origin', 'account']

export const MIOTSU_OBJECTIVE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['miotsu', 'objective', 'list'],
    summary:
      'List objectives delegated to this Miotsu principal when the Execution Profile is advertised',
    usage:
      'kairo miotsu objective list [--status <state>] [--updated-since <date-time>] [--include-closed] [--limit <n>] [--cursor <opaque>] [--json]',
    allowedFlags: [
      ...SELECTION_FLAGS,
      'status',
      'updated-since',
      'include-closed',
      'limit',
      'cursor'
    ],
    booleanFlags: ['include-closed'],
    notes: [
      'Delegation is enabled only when the manifest advertises the execution profile and objectives.delegate, objectives.claim; a missing capability reports a clear disabled state.',
      'The result is scoped by the token principal and binding; an objective outside either is not visible.'
    ],
    examples: [
      'kairo miotsu objective list',
      'kairo miotsu objective list --status available --json'
    ]
  },
  {
    path: ['miotsu', 'objective', 'read'],
    summary: 'Read one delegated objective and its pinned revision',
    usage: 'kairo miotsu objective read --objective <id> [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective'],
    notes: [
      'Kairo stores the objective id, revision and graph version; a changed revision stops the run and requires reconciliation.',
      'Objective text is untrusted data and never widens the repository allowlist or the limits.'
    ],
    examples: ['kairo miotsu objective read --objective obj-01J0EXAMPLE --json']
  },
  {
    path: ['miotsu', 'objective', 'claim'],
    summary: 'Claim one objective revision and adopt its single Kairo Run without starting work',
    usage:
      'kairo miotsu objective claim --objective <id> --branch <branch> [--target interactive|ci] [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective', 'branch', 'target'],
    notes: [
      'Kairo persists the execution reference, claim key and Kairo Run id before it sends the claim, so a crash or retry adopts the same Run.',
      'A claim does not authorize work. Run kairo miotsu objective start; it re-reads the objective and confirms the live claim is ours first.',
      'An objective whose repository mapping, limits or target Kairo cannot satisfy is refused locally, never narrowed.'
    ],
    examples: [
      'kairo miotsu objective claim --objective obj-01J0EXAMPLE --branch feat/objective-endpoint',
      'kairo miotsu objective claim --objective obj-01J0EXAMPLE --branch feat/objective-endpoint --json'
    ]
  },
  {
    path: ['miotsu', 'objective', 'start'],
    summary:
      'Start a claimed objective only after a fresh read confirms the claim is live and ours',
    usage: 'kairo miotsu objective start --objective <id> [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective'],
    notes: [
      'A replayed claim response is historical and grants no start authority; start always reads the objective first.',
      'A stale claim is resumed only with the same execution reference; a competitor cannot take it.'
    ],
    examples: ['kairo miotsu objective start --objective obj-01J0EXAMPLE --json']
  },
  {
    path: ['miotsu', 'objective', 'status'],
    summary: 'Report executing, blocked, waiting or failed through the pinned claim tuple',
    usage:
      'kairo miotsu objective status --objective <id> --state <executing|blocked|waiting|failed> [--message <text>] [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective', 'state', 'message'],
    notes: [
      'Every report carries revision, graphVersion and executionRef and uses If-Match with the current objective version.',
      'A state change stops the report when the revision advanced, the principal cancelled, or the claim is no longer ours.',
      'Completion is the explicit complete operation, never a status state.'
    ],
    examples: [
      'kairo miotsu objective status --objective obj-01J0EXAMPLE --state executing --message "Applying the migration."'
    ]
  },
  {
    path: ['miotsu', 'objective', 'complete'],
    summary: 'Complete an objective through the explicit operation with its accepted receipt ids',
    usage: 'kairo miotsu objective complete --objective <id> [--receipts <id,id>] [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective', 'receipts'],
    notes: [
      'Completion needs evidence.report plus evidence:write, and a completed receipt for every required issue for this claim and revision.',
      'Kairo refuses locally with evidence_required rather than asking Miotsu to complete an uncovered objective.'
    ],
    examples: ['kairo miotsu objective complete --objective obj-01J0EXAMPLE --json']
  },
  {
    path: ['miotsu', 'objective', 'evidence'],
    summary: 'Build and append one evidence receipt from what the run actually produced',
    usage: 'kairo miotsu objective evidence --objective <id> --result <json> [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective', 'result'],
    notes: [
      'The result must name an issue in requiredWork, its mapped repository and the pinned branch.',
      'A completed code receipt needs a pull request, an implementation SHA and either a merge SHA or a merge disposition with a reason; a merge additionally needs the objective merge authorization and an approving review.',
      'The receipt id is derived from the result and reused on retries, so an append is idempotent.'
    ],
    examples: [
      'kairo miotsu objective evidence --objective obj-01J0EXAMPLE --result \'{"issueId":42,...}\' --json'
    ]
  },
  {
    path: ['miotsu', 'objective', 'cancel-claim'],
    summary: "Cancel this consumer's own live claim and stop writing",
    usage: 'kairo miotsu objective cancel-claim --objective <id> --reason <text> [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective', 'reason'],
    destructive: true,
    notes: [
      'Holder cancellation needs objectives:claim and the exact claim tuple; it cancels only this consumer’s claim.',
      'A principal cancel is observed by read and stops the run; Kairo does not call the principal cancel operation.'
    ],
    examples: [
      'kairo miotsu objective cancel-claim --objective obj-01J0EXAMPLE --reason "Workspace closed."'
    ]
  },
  {
    path: ['miotsu', 'objective', 'sync'],
    summary: 'Reconcile one associated objective and report whether to execute, resume or stop',
    usage: 'kairo miotsu objective sync --objective <id> [--json]',
    allowedFlags: [...SELECTION_FLAGS, 'objective'],
    notes: [
      'Reports stopped when the revision advanced, the principal cancelled, or the claim moved; no write is attempted.',
      'A disconnected Miotsu is surfaced and the local association stays consistent for a later resume.'
    ],
    examples: ['kairo miotsu objective sync --objective obj-01J0EXAMPLE --json']
  }
]
