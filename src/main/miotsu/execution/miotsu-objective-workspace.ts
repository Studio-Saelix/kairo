import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export type ObjectiveWorkspace = Readonly<{ id: string; path: string; branch: string }>

/** The claimed work branch names the one workspace an objective's Tasks run in. */
export async function resolveObjectiveWorkspace(
  runtime: OrcaRuntimeService,
  branch: string
): Promise<ObjectiveWorkspace | null> {
  try {
    const listed = await runtime.parts.catalog.listWorkspaceReferences(`branch:${branch}`)
    return {
      id: listed.worktree.id,
      path: listed.worktree.path,
      branch: listed.worktree.branch ?? branch
    }
  } catch {
    return null
  }
}
