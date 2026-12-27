import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { Icon } from './console-icons.js'
import { PAGES, type Page } from './console-routes.js'
import { Face } from './pictures.js'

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
        <Face name={viewer.name || viewer.email} size={30} isYou isHere />
        <span>
          <strong>{viewer.name || viewer.email}</strong>
          <small>Owner, {viewer.team}</small>
        </span>
      </header>
      <h3>Settings</h3>
      {PAGES.filter((entry) => entry.area === 'settings').map((entry) => (
        <button
          key={entry.path}
          type="button"
          aria-current={entry.path === page.path ? 'page' : undefined}
          onClick={() => open(entry.path)}
        >
          <Icon name={entry.icon} size={16} />
          <span>{entry.title}</span>
        </button>
      ))}
      <button type="button" onClick={onSignOut}>
        <Icon name="signOut" size={16} />
        <span>Sign out</span>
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
        className="profile-button"
        aria-label={`Profile and settings, ${viewer.name || viewer.email}`}
        title="Profile and settings"
        aria-current={page.area === 'settings' ? 'page' : undefined}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Face name={viewer.name || viewer.email} size={30} isYou isHere />
      </button>
      {open && (
        <div className="profile-menu">
          <ProfileItems page={page} onLeave={() => setOpen(false)} onSignOut={onSignOut} />
        </div>
      )}
    </div>
  )
}
