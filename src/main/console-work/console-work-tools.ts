// The project tools this computer is signed in to, and what Kairo can do with an issue in each (ADR-0012).
import type { MiotsuConnectionStatus } from '../../shared/miotsu/miotsu-credential-types'
import {
  resolveMiotsuActionAvailability,
  type MiotsuTaskAction
} from '../../shared/miotsu/miotsu-action-availability'
import { getMiotsuConnectionService } from '../miotsu/credentials/miotsu-service'
import type {
  WORK_TOOL_ACTIONS,
  WorkHostTools
} from '../../../cloud/packages/connector-contract/src/work-messages'
import { CONSOLE_TOOLS } from './console-work-issues'

type ToolAction = (typeof WORK_TOOL_ACTIONS)[number]

const EVERY_TOOL: readonly ToolAction[] = ['create', 'move', 'comment']
const WITH_LINKS: readonly ToolAction[] = [...EVERY_TOOL, 'link_pull_request']
const MIOTSU_ACTIONS: readonly (readonly [ToolAction, MiotsuTaskAction])[] = [
  ['create', 'createIssue'],
  ['move', 'transition'],
  ['comment', 'comment'],
  ['link_pull_request', 'linkPullRequest']
]
// GitHub's and GitLab's own programs are started to ask, so not for every report.
const PROGRAMS_EVERY_MS = 30 * 60_000

export type ConsoleToolSource = {
  linear: () => Promise<boolean>
  jira: () => Promise<boolean>
  miotsu: () => Promise<readonly MiotsuConnectionStatus[]>
  programs: () => Promise<{ github: boolean; gitlab: boolean }>
}

const SIGNED_IN: ConsoleToolSource = {
  linear: async () => {
    const [
      { LEGACY_WORKSPACE_ID },
      { getWorkspaceFile, workspaceLoginFileCache, workspaceTokenFileCache }
    ] = await Promise.all([
      import('../linear/accounts/linear-credential-paths'),
      import('../linear/accounts/linear-workspace-registry')
    ])
    const { workspaces } = await getWorkspaceFile()
    const ids = [LEGACY_WORKSPACE_ID, ...workspaces.map((workspace) => workspace.id)]
    const stored = ids.flatMap((id) => [
      workspaceTokenFileCache.has(id),
      workspaceLoginFileCache.has(id)
    ])
    return (await Promise.all(stored)).includes(true)
  },
  jira: async () =>
    (await (await import('../jira/site-credential-store')).getSiteFile()).sites.length > 0,
  miotsu: async () => {
    const status = await getMiotsuConnectionService().status()
    return status.ok ? status.connections : []
  },
  programs: async () => {
    const { runPreflightCheck } = await import('../preflight/agent-detection')
    const { gh, glab } = await runPreflightCheck()
    return { github: gh.authenticated, gitlab: glab?.authenticated === true }
  }
}

export function consoleToolsReader(
  source: ConsoleToolSource = SIGNED_IN,
  now: () => number = Date.now
): () => Promise<WorkHostTools> {
  let programs = { github: false, gitlab: false }
  let askedAt = -Infinity
  return async () => {
    if (now() - askedAt >= PROGRAMS_EVERY_MS) {
      askedAt = now()
      // They can take seconds to answer, so what they say goes with a later report.
      void source.programs().then(
        (found) => (programs = found),
        () => {}
      )
    }
    const { github, gitlab } = programs
    const [linear, jira, miotsu] = await Promise.all([
      source.linear().catch(() => false),
      source.jira().catch(() => false),
      source.miotsu().catch(() => [])
    ])
    const connected = miotsu.filter((connection) => connection.credentialPresent)
    // With several Miotsu accounts, only what each of them allows.
    const miotsuAllows = MIOTSU_ACTIONS.filter(([, action]) =>
      connected.every((one) => resolveMiotsuActionAvailability(one, action).available)
    ).map(([allowed]) => allowed)
    return [
      ...(github ? [{ ...CONSOLE_TOOLS.github, allows: [...WITH_LINKS] }] : []),
      ...(gitlab ? [{ ...CONSOLE_TOOLS.gitlab, allows: [...EVERY_TOOL] }] : []),
      ...(linear ? [{ ...CONSOLE_TOOLS.linear, allows: [...WITH_LINKS] }] : []),
      ...(jira ? [{ ...CONSOLE_TOOLS.jira, allows: [...EVERY_TOOL] }] : []),
      ...(connected.length > 0 ? [{ ...CONSOLE_TOOLS.miotsu, allows: miotsuAllows }] : [])
    ]
  }
}
