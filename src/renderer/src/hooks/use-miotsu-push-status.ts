import { useEffect } from 'react'
import type { MiotsuPushStatus } from '../../../shared/miotsu/miotsu-push-types'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '@/store'

/** Keeps the renderer's push health current and follows main's status pushes. */
export function useMiotsuPushStatus(
  target: RuntimeClientTarget,
  enabled = true
): MiotsuPushStatus | null {
  const status = useAppStore((state) => state.miotsuPushStatus)
  const check = useAppStore((state) => state.checkMiotsuPushStatus)
  const setStatus = useAppStore((state) => state.setMiotsuPushStatus)

  useEffect(() => {
    if (enabled) {
      void check(target)
    }
  }, [check, enabled, target])

  useEffect(() => {
    const subscribe = window.api?.miotsu?.onPushStatus
    if (typeof subscribe !== 'function') {
      return
    }
    return subscribe(setStatus)
  }, [setStatus])

  return status
}
