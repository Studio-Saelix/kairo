import path from 'node:path'
import { discoverCleanTargetsPreservingLfs } from './git-checkpoint-clean-discovery'
import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { disableLfsFilterConfigArgs } from './git-checkpoint-lfs-filters'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import { resolveRestoreCandidatesWithFallbackLfs } from './git-checkpoint-restore-candidates'
import { prepareSeededRestoreContext } from './git-checkpoint-restore-context'
import { hasTrackedFilesInCheckpoint, parseDiffFilesRaw } from './git-checkpoint-restore-inspect'
import { preflightSubmoduleCheckpoints } from './git-checkpoint-restore-preflight'

/** A path a restore would write back or remove, from `cwd`; a removed folder ends in a slash. */
export type CheckpointRestoreChange = { path: string; change: 'restore' | 'remove' }

/** What `restoreGitCheckpoint` would change, found the way it finds it and without touching a file.
 *  Null when the checkpoint is gone. */
export async function listGitCheckpointRestore(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<CheckpointRestoreChange[] | null> {
  const commitOid = await resolveCheckpointCommit(target, checkpointRef)
  if (!commitOid) {
    return null
  }
  const changes = await listWorktreeRestore(target, commitOid)
  for (const sub of await preflightSubmoduleCheckpoints(target, commitOid, checkpointRef)) {
    const inside = path.relative(target.cwd, sub.cwd).replaceAll('\\', '/')
    const subChanges = await listWorktreeRestore({ ...target, cwd: sub.cwd }, sub.commitOid)
    changes.push(...subChanges.map((entry) => ({ ...entry, path: `${inside}/${entry.path}` })))
  }
  return changes.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

async function listWorktreeRestore(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<CheckpointRestoreChange[]> {
  const ctx = await prepareSeededRestoreContext(target, { commitOid })
  try {
    const { liveAttrsTracker, longPaths, scratchEnv, wslDistro, cwdPrefix } = ctx
    let lfsFilters: readonly string[] = ctx.lfsFilters
    const restored: string[] = []
    if (await hasTrackedFilesInCheckpoint(target, commitOid)) {
      const sparse = await runCheckpointGit(target, ['config', '--bool', 'core.sparseCheckout'], {
        allowNonZeroExit: true
      })
      const declared = lfsFilters.filter(
        (name) =>
          ctx.lfsFilterConfig.lfsFilters.includes(name) ||
          ctx.lfsFilterConfig.declaredFilters.has(name)
      )
      const gitArgs = [
        ...CHECKPOINT_INDEX_CONFIG,
        ...disableLfsFilterConfigArgs(declared),
        ...longPaths,
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.safecrlf=false'
      ]
      await runCheckpointGit(target, [...gitArgs, 'read-tree', '--reset', commitOid], {
        env: scratchEnv
      })
      await runCheckpointGit(target, [...gitArgs, 'update-index', '-q', '--refresh'], {
        env: scratchEnv,
        allowNonZeroExit: true
      })
      const diff = await runCheckpointGit(
        target,
        [...gitArgs, 'diff-files', '--raw', '-z', '--', '.'],
        { env: scratchEnv }
      )
      const resolved = await resolveRestoreCandidatesWithFallbackLfs({
        target,
        topTarget: ctx.topTarget,
        commitOid,
        rawEntries: parseDiffFilesRaw(diff.stdout),
        sparseCheckout: sparse.stdout.trim() === 'true',
        wslDistro,
        lfsFilters,
        lfsFilterConfig: ctx.lfsFilterConfig,
        scratchEnv,
        liveAttrsTracker,
        checkpointCoreAttrs: await liveAttrsTracker.getCheckpointCoreAttributes(commitOid)
      })
      lfsFilters = resolved.lfsFilters
      for (const { relFromTop } of [...resolved.diffEntries, ...resolved.manualEntries]) {
        restored.push(
          relFromTop.startsWith(cwdPrefix) ? relFromTop.slice(cwdPrefix.length) : relFromTop
        )
      }
    }
    // The scratch index holds the checkpoint's files, so everything untracked by it is newer.
    const { targets } = await discoverCleanTargetsPreservingLfs({
      target,
      longPaths,
      env: scratchEnv,
      wslDistro,
      lfsFilters,
      protectedLfsPaths: new Set(),
      liveAttrsEnv: liveAttrsTracker.getEnv(),
      liveAttrsGitArgs: liveAttrsTracker.getGitArgs(),
      syncLiveAttributes: (paths) =>
        liveAttrsTracker.syncPathsFromTop(paths.map((entry) => `${cwdPrefix}${entry}`)),
      validateHostPaths: false
    })
    return [
      ...restored.map((entry) => ({ path: entry, change: 'restore' as const })),
      ...targets.map((entry) => ({ path: entry, change: 'remove' as const }))
    ]
  } finally {
    await ctx.scratch.cleanup()
  }
}
