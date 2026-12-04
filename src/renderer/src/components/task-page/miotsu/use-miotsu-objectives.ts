import { useEffect, useState } from 'react'
import type { MiotsuCredentialError } from '../../../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuObjectiveRecord } from '../../../../../shared/miotsu/miotsu-objective-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { listMiotsuObjectives } from '@/runtime/miotsu/runtime-miotsu-push-client'
import type { MiotsuSelection } from '@/runtime/miotsu/runtime-miotsu-issue-client'

/** K1's read-only objective page; it never claims, starts or mutates an objective. */
export function useMiotsuObjectives(input: {
  enabled: boolean
  target: RuntimeClientTarget | null
  selection: MiotsuSelection | null
  refreshNonce: number
}) {
  const [objectives, setObjectives] = useState<MiotsuObjectiveRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<MiotsuCredentialError | null>(null)

  useEffect(() => {
    if (!input.enabled || input.target === null || input.selection === null) {
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    void listMiotsuObjectives(input.target, input.selection, {
      includeClosed: true,
      limit: 10,
      maxPages: 1
    }).then((result) => {
      if (cancelled) {
        return
      }
      setLoading(false)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setObjectives([...result.page.items])
    })
    return () => {
      cancelled = true
    }
  }, [input.enabled, input.refreshNonce, input.selection, input.target])

  return { objectives, loading, error, reset: () => setObjectives([]) }
}
