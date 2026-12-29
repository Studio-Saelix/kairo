import { useState, type ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { Icon } from './console-icons.js'
import { formatClock } from './console-text.js'

export function PageHead({
  title,
  lede,
  end
}: {
  title: string
  lede?: ReactNode
  end?: ReactNode
}): ReactNode {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {lede !== undefined && <p>{lede}</p>}
      </div>
      {end !== undefined && <div className="page-head-end">{end}</div>}
    </header>
  )
}

/** A list too long to show at once, folded behind how many more there are. */
export function Fold({ label, children }: { label: string; children: ReactNode }): ReactNode {
  const [isOpen, setOpen] = useState(false)
  return (
    <>
      {isOpen && children}
      <button
        type="button"
        className="fold"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        {isOpen ? 'Show less' : label}
        <Icon name="chevron" size={14} />
      </button>
    </>
  )
}

/** Holds the place of a fact that no computer sends yet. */
export function NotReported({
  children = 'Not reported yet'
}: {
  children?: ReactNode
}): ReactNode {
  return <span className="tag">{children}</span>
}

export function Switch({
  on,
  label,
  disabled,
  onChange
}: {
  on: boolean
  label: string
  disabled?: boolean
  onChange: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
    />
  )
}

/** A few choices side by side, one of them picked. */
export function Segmented<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange
}: {
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  disabled?: boolean
  onChange?: (value: Value) => void
}): ReactNode {
  return (
    <span className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={label}
            value={option.value}
            checked={option.value === value}
            disabled={disabled}
            onChange={() => onChange?.(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </span>
  )
}

export function Section({
  title,
  note,
  children
}: {
  title: string
  note?: ReactNode
  children: ReactNode
}): ReactNode {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {note}
      </div>
      {children}
    </section>
  )
}

export function Empty({ children }: { children: ReactNode }): ReactNode {
  return <p className="empty">{children}</p>
}

// A failed read is never drawn as an empty list: it says so, or shows the older copy with its age.
export function Loaded<Body>({
  resource,
  what,
  children
}: {
  resource: Readonly<{ body: Body | null; readAt: number | null; failed: boolean }>
  what: string
  children: (body: Body) => ReactNode
}): ReactNode {
  const { refresh } = useConsole()
  const retry = (
    <button type="button" className="link" onClick={() => void refresh()}>
      Try again
    </button>
  )
  if (resource.body === null) {
    return resource.failed ? (
      <p className="read-error" role="alert">
        Could not load {what}. {retry}
      </p>
    ) : (
      <div className="skeleton" role="status" aria-label={`Loading ${what}`}>
        <i />
        <i />
        <i />
      </div>
    )
  }
  return (
    <>
      {resource.failed && resource.readAt !== null && (
        <p className="read-error" role="status">
          Could not refresh {what}. This is from {formatClock(resource.readAt)}. {retry}
        </p>
      )}
      {children(resource.body)}
    </>
  )
}

export function Outside({ href, children }: { href: string; children: ReactNode }): ReactNode {
  return (
    <a className="link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

export function Facts({ children }: { children: ReactNode }): ReactNode {
  return <dl className="facts">{children}</dl>
}

export function Fact({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}
