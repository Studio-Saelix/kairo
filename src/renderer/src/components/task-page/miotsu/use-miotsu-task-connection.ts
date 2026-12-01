import { useCallback, useMemo, useState } from 'react'
import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import { miotsuConnectionKey } from './miotsu-connection-selection'
import { findMiotsuTaskConnections } from './miotsu-provider-availability'

/** Picks the task page's Miotsu connection, keeping more than one verified account a real choice. */
export function useMiotsuTaskConnection(
  connections: readonly MiotsuConnectionStatus[],
  statusCurrent: boolean
) {
  const taskConnections = useMemo(() => findMiotsuTaskConnections(connections), [connections])
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const connection = useMemo(() => {
    if (!statusCurrent) {
      return null
    }
    const selected = taskConnections.find(
      (candidate) => miotsuConnectionKey(candidate) === selectedKey
    )
    return selected ?? taskConnections[0] ?? null
  }, [selectedKey, statusCurrent, taskConnections])
  const select = useCallback((key: string) => setSelectedKey(key), [])
  return {
    miotsuTaskConnections: taskConnections,
    miotsuConnection: connection,
    miotsuConnected: statusCurrent && taskConnections.length > 0,
    selectMiotsuConnection: select
  }
}
