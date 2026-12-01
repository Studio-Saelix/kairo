import React from 'react'

/** A neutral link mark for Miotsu until the instance supplies a brand icon. */
export function MiotsuIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
      <path d="M12 2.5a3 3 0 0 1 1.5 5.6v2.2h3.2a3 3 0 1 1 0 1.6h-3.2v2.2a3 3 0 1 1-1.6 0v-2.2H8.7a3 3 0 1 1 0-1.6h3.2V8.1A3 3 0 0 1 12 2.5Zm0 1.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm6.7 5.2a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm-13.4 0a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm6.7 5.2a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z" />
    </svg>
  )
}
