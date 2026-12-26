import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { readStored, store } from './browser-storage.js'
import { DEFAULT_LOOK, paintLook, type Look } from './sky-themes.js'

const LOOK_KEY = 'kairo-cloud-look'

export function useLook(): [Look, (change: Partial<Look>) => void] {
  const [look, setLook] = useState<Look>(() => ({
    ...DEFAULT_LOOK,
    ...(readStored(LOOK_KEY) as Partial<Look> | null)
  }))
  useLayoutEffect(() => {
    paintLook(look)
    const repaint = (): void => paintLook(look)
    const scheme = window.matchMedia('(prefers-color-scheme: dark)')
    scheme.addEventListener('change', repaint)
    return () => scheme.removeEventListener('change', repaint)
  }, [look])
  useEffect(() => {
    if (!look.followHour) {
      return
    }
    const everyMinute = window.setInterval(() => paintLook(look), 60_000)
    return () => window.clearInterval(everyMinute)
  }, [look])
  const change = useCallback(
    (next: Partial<Look>) => {
      const changed = { ...look, ...next }
      store(LOOK_KEY, changed)
      setLook(changed)
    },
    [look]
  )
  return [look, change]
}
