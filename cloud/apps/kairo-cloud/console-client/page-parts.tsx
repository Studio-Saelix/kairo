import type { ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { formatClock } from './console-text.js'

export function PageHead({ title, lede }: { title: string; lede?: ReactNode }): ReactNode {
  return (
    <header className="page-head">
      <h1>{title}</h1>
      {lede !== undefined && <p>{lede}</p>}
    </header>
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
        {note !== undefined && <span className="note">{note}</span>}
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

export type Column<Row> = Readonly<{
  label: string
  render: (row: Row) => ReactNode
  // Dropped on narrow pages; the details panel holds the same fact.
  wideOnly?: boolean
  align?: 'end'
}>

export function RecordTable<Row>({
  label,
  rows,
  columns,
  rowKey,
  onOpen,
  isOpen
}: {
  label: string
  rows: readonly Row[]
  columns: readonly Column<Row>[]
  rowKey: (row: Row) => string
  onOpen?: (row: Row) => void
  isOpen?: (row: Row) => boolean
}): ReactNode {
  const classOf = (column: Column<Row>): string =>
    [column.wideOnly === true ? 'wide-only' : '', column.align ?? ''].join(' ').trim()
  return (
    <table className={onOpen === undefined ? 'records' : 'records openable'} aria-label={label}>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.label} scope="col" className={classOf(column)}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const open = isOpen?.(row) ?? false
          return (
            <tr key={rowKey(row)} data-open={open || undefined}>
              {columns.map((column, index) => (
                <td key={column.label} className={classOf(column)}>
                  {index === 0 && onOpen !== undefined ? (
                    <button type="button" aria-expanded={open} onClick={() => onOpen(row)}>
                      {column.render(row)}
                    </button>
                  ) : (
                    column.render(row)
                  )}
                </td>
              ))}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

export function Named({ name, about }: { name: ReactNode; about?: ReactNode }): ReactNode {
  return (
    <span className="named">
      <strong>{name}</strong>
      {about !== undefined && <small>{about}</small>}
    </span>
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
