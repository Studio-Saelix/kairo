import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { Icon } from './console-icons.js'
import { AREA_LABELS, PAGES, type Page } from './console-routes.js'

function initials(name: string, email: string): string {
  const words = (name || email).split(/[\s@._-]+/).filter(Boolean)
  return words
    .slice(0, name ? 2 : 1)
    .map((word) => word.charAt(0).toUpperCase())
    .join('')
}

export function ProfileItems({
  page,
  onLeave,
  onSignOut
}: {
  page: Page
  onLeave: () => void
  onSignOut: () => void
}): ReactNode {
  const { viewer, go } = useConsole()
  const open = (path: string): void => {
    onLeave()
    go(path)
  }
  return (
    <div className="profile-items" role="group" aria-label="Your profile">
      <header>
        <span className="face" aria-hidden="true">
          {initials(viewer.name, viewer.email)}
        </span>
        <span>
          <strong>{viewer.name || viewer.email}</strong>
          <small>{viewer.name ? viewer.email : viewer.operator ? 'Operator' : 'Member'}</small>
          <small>{viewer.team}</small>
        </span>
      </header>
      <h2>{AREA_LABELS.settings}</h2>
      {PAGES.filter((entry) => entry.area === 'settings').map((entry) => (
        <button
          key={entry.path}
          type="button"
          aria-current={entry.path === page.path ? 'page' : undefined}
          onClick={() => open(entry.path)}
        >
          <Icon name={entry.icon} size={16} />
          {entry.title}
        </button>
      ))}
      <button type="button" className="sign-out" onClick={onSignOut}>
        <Icon name="signOut" size={16} />
        Sign out
      </button>
    </div>
  )
}

export function ProfileMenu({
  page,
  onSignOut
}: {
  page: Page
  onSignOut: () => void
}): ReactNode {
  const { viewer } = useConsole()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) {
      return
    }
    const closeOutside = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return
      }
      setOpen(false)
      opener.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])
  return (
    <div className="profile" ref={root}>
      <button
        ref={opener}
        type="button"
        className="face"
        aria-label={`Profile and settings, ${viewer.name || viewer.email}`}
        title="Profile and settings"
        aria-current={page.area === 'settings' ? 'page' : undefined}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {initials(viewer.name, viewer.email)}
      </button>
      {open && (
        <div className="popover">
          <ProfileItems page={page} onLeave={() => setOpen(false)} onSignOut={onSignOut} />
        </div>
      )}
    </div>
  )
}
