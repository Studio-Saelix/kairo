import type { MiotsuPushFrame } from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuObjectiveStatus } from '../../../shared/miotsu/miotsu-objective-types'
import { miotsuPushConnectionKey } from './miotsu-push-store'
import type { MiotsuPushStore } from './miotsu-push-store'

export type MiotsuPushFrameOutcome = 'applied' | 'duplicate' | 'ignored'

/**
 * The single entry point for objective frames. K3 records and shows what arrived; worktree creation,
 * claim and start are deliberately absent until K4. `profiles/execution-v1/03-operations.md` 14.3.
 */
export async function applyMiotsuPushFrame(
  store: MiotsuPushStore,
  connection: Readonly<{ installationId: string; apiOrigin: string; account: string }>,
  frame: MiotsuPushFrame,
  now: string = new Date().toISOString()
): Promise<MiotsuPushFrameOutcome> {
  if (frame.type === 'ready' || frame.type === 'reset') {
    return 'ignored'
  }
  const connectionKey = miotsuPushConnectionKey(connection)
  if (frame.type === 'cancel') {
    const previous = await store.received(connectionKey, frame.objectiveId)
    await store.putReceived(connectionKey, {
      objectiveId: frame.objectiveId,
      revision: Math.max(frame.revision, previous?.revision ?? 0),
      status: 'cancelled',
      graphVersion: previous?.graphVersion ?? '',
      ...(previous?.deliveryId === undefined ? {} : { deliveryId: previous.deliveryId }),
      ...(previous?.deliveryName === undefined ? {} : { deliveryName: previous.deliveryName }),
      target: previous?.target ?? null,
      repository: previous?.repository ?? null,
      baseBranch: previous?.baseBranch ?? null,
      issueRefs: previous?.issueRefs ?? [],
      source: 'stream',
      receivedAt: now,
      cancelledAt: frame.cancelledAt
    })
    return 'applied'
  }
  const previous = await store.received(connectionKey, frame.objectiveId)
  if (
    previous !== null &&
    previous.revision === frame.revision &&
    previous.status === frame.status &&
    isLiveClaim(previous.status)
  ) {
    return 'duplicate'
  }
  await store.putReceived(connectionKey, {
    objectiveId: frame.objectiveId,
    revision: frame.revision,
    status: frame.status,
    graphVersion: frame.graphVersion,
    deliveryId: frame.deliveryId,
    target: frame.target ?? null,
    repository: frame.repository ?? null,
    baseBranch: frame.baseBranch ?? null,
    issueRefs: frame.issueRefs ?? [],
    source: 'stream',
    receivedAt: now,
    cancelledAt: null
  })
  return 'applied'
}

/** The reset view is authoritative for what it returns; a non-terminal record it omits is kept. */
export function isTerminalObjectiveStatus(status: MiotsuObjectiveStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

function isLiveClaim(status: MiotsuObjectiveStatus): boolean {
  return status === 'claimed' || status === 'executing' || status === 'stale'
}
