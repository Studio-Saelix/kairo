import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useConsole, type Selection } from './console-data.js'
import { Glyph, Icon } from './console-icons.js'
import { entityKey, mentionFrom, mentionUnder, type Mention, type PreviewEntity } from './entity-mention.js'
import { ENTITY_KINDS, summarizeEntity } from './entity-summary.js'

const REST_MS = 380
const NEXT_REST_MS = 110
const WARM_MS = 500
const LEAVE_MS = 240
const HOLD_MS = 430
const HOLD_SLOP_PX = 9
const EDGE_PX = 10
const GAP_PX = 7

type Opener = 'pointer' | 'keyboard' | 'touch'
type Preview = Readonly<{
  trail: readonly PreviewEntity[]
  element: HTMLElement
  opener: Opener
  motion: 'in' | 'onward' | 'back'
}>

type EntityPreviews = Readonly<{
  preview: Preview | null
  show: (found: Mention, opener: Opener) => void
  follow: (entity: PreviewEntity) => void
  goBack: () => void
  close: (returnFocus?: boolean) => void
}>

function useEntityPreviews(): EntityPreviews {
  const [preview, setPreview] = useState<Preview | null>(null)
  const latest = useRef(preview)
  useLayoutEffect(() => {
    latest.current = preview
  }, [preview])

  const close = useCallback((returnFocus = false) => {
    const open = latest.current
    setPreview(null)
    if (returnFocus && open?.element.isConnected) {
      open.element.focus({ preventScroll: true })
    }
  }, [])
  const show = useCallback(({ entity, element }: Mention, opener: Opener) => {
    setPreview({ trail: [entity], element, opener, motion: 'in' })
  }, [])
  const follow = useCallback((entity: PreviewEntity) => {
    setPreview((open) => open && { ...open, trail: [...open.trail, entity], motion: 'onward' })
  }, [])
  const goBack = useCallback(() => {
    setPreview((open) =>
      open && open.trail.length > 1 ? { ...open, trail: open.trail.slice(0, -1), motion: 'back' } : open
    )
  }, [])
  return { preview, show, follow, goBack, close }
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('input, textarea, select') !== null
}

function isInPreview(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.preview') !== null
}

// One set of document listeners serves every mention, so the pages that carry one need no wiring.
function useMentionGestures(previews: EntityPreviews): void {
  const latest = useRef(previews)
  useLayoutEffect(() => {
    latest.current = previews
  })
  useEffect(() => {
    let rest: number | undefined
    let leave: number | undefined
    let hold: number | undefined
    let over: HTMLElement | null = null
    let closedAt = 0
    let press = { x: 0, y: 0 }
    let swallowClick = false
    let spaceHeld = false

    const closeSoon = (): void => {
      window.clearTimeout(leave)
      leave = window.setTimeout(() => {
        closedAt = Date.now()
        latest.current.close()
      }, LEAVE_MS)
    }
    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerType !== 'mouse') {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > HOLD_SLOP_PX) {
          window.clearTimeout(hold)
        }
        return
      }
      if (event.buttons !== 0) {
        return
      }
      const { preview, show } = latest.current
      if (isInPreview(event.target)) {
        over = null
        window.clearTimeout(rest)
        window.clearTimeout(leave)
        return
      }
      const found = mentionUnder(event)
      if (found?.element === over && over !== null) {
        return
      }
      over = found?.element ?? null
      window.clearTimeout(rest)
      if (preview !== null && preview.opener !== 'pointer') {
        return
      }
      if (found !== null && preview?.element === found.element) {
        window.clearTimeout(leave)
        return
      }
      if (preview !== null) {
        closeSoon()
      }
      if (found === null) {
        return
      }
      const wait = preview !== null || Date.now() - closedAt < WARM_MS ? NEXT_REST_MS : REST_MS
      rest = window.setTimeout(() => {
        window.clearTimeout(leave)
        if (found.element.isConnected) {
          show(found, 'pointer')
        }
      }, wait)
    }
    const onPointerDown = (event: PointerEvent): void => {
      window.clearTimeout(rest)
      swallowClick = false
      if (isInPreview(event.target)) {
        return
      }
      const { preview, close, show } = latest.current
      if (preview !== null) {
        close()
        // The tap that puts the sheet away must not also press what is under it.
        swallowClick = preview.opener === 'touch'
        if (swallowClick) {
          return
        }
      }
      if (event.pointerType === 'mouse') {
        return
      }
      press = { x: event.clientX, y: event.clientY }
      const found = mentionUnder(event)
      if (found === null) {
        return
      }
      window.clearTimeout(hold)
      hold = window.setTimeout(() => {
        swallowClick = true
        show(found, 'touch')
      }, HOLD_MS)
    }
    const endHold = (): void => window.clearTimeout(hold)
    const onClick = (event: MouseEvent): void => {
      if (!swallowClick) {
        return
      }
      swallowClick = false
      event.preventDefault()
      event.stopPropagation()
    }
    const onContextMenu = (event: Event): void => {
      if (swallowClick) {
        event.preventDefault()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) {
        return
      }
      const { preview, show, goBack, close } = latest.current
      if (preview !== null && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (preview.trail.length > 1) {
          goBack()
        } else {
          close(preview.opener !== 'pointer')
        }
      } else if (event.key === ' ' && !isInPreview(event.target)) {
        const found = mentionFrom(event.target)
        if (found === null) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        spaceHeld = true
        const button = (event.target as Element).closest<HTMLElement>('button')
        if (!event.repeat) {
          show({ ...found, element: button ?? found.element }, 'keyboard')
        }
      }
    }
    // A button acts when Space is let go, so that half is cancelled too.
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key !== ' ' || !spaceHeld) {
        return
      }
      spaceHeld = false
      event.preventDefault()
    }
    const onScroll = (event: Event): void => {
      const { preview, close } = latest.current
      if (preview !== null && !isInPreview(event.target)) {
        close()
      }
    }
    const onLeaveWindow = (): void => {
      over = null
      window.clearTimeout(rest)
      if (latest.current.preview?.opener === 'pointer') {
        closeSoon()
      }
    }

    const controller = new AbortController()
    const { signal } = controller
    const early = { capture: true, signal }
    document.addEventListener('pointermove', onPointerMove, { signal })
    document.addEventListener('pointerdown', onPointerDown, early)
    document.addEventListener('pointerup', endHold, { signal })
    document.addEventListener('pointercancel', endHold, { signal })
    document.addEventListener('click', onClick, early)
    document.addEventListener('contextmenu', onContextMenu, { signal })
    document.addEventListener('keydown', onKeyDown, early)
    document.addEventListener('keyup', onKeyUp, early)
    document.addEventListener('scroll', onScroll, early)
    document.documentElement.addEventListener('pointerleave', onLeaveWindow, { signal })
    return () => {
      controller.abort()
      window.clearTimeout(rest)
      window.clearTimeout(leave)
      window.clearTimeout(hold)
    }
  }, [])
}

function placeBeside(card: HTMLElement, preview: Preview): void {
  const anchor = preview.element.getBoundingClientRect()
  const below = window.innerHeight - anchor.bottom - GAP_PX - EDGE_PX
  const above = anchor.top - GAP_PX - EDGE_PX
  const isAbove = card.scrollHeight > below && above > below
  const left = Math.max(EDGE_PX, Math.min(window.innerWidth - card.offsetWidth - EDGE_PX, anchor.left - 4))
  card.style.left = `${left}px`
  card.style.top = isAbove ? 'auto' : `${anchor.bottom + GAP_PX}px`
  card.style.bottom = isAbove ? `${window.innerHeight - anchor.top + GAP_PX}px` : 'auto'
  card.style.maxHeight = `${isAbove ? above : below}px`
}

function PreviewBody({
  entity,
  previews,
  onOpen
}: {
  entity: PreviewEntity
  previews: EntityPreviews
  onOpen: (selection: Selection) => void
}): ReactNode {
  const { data } = useConsole()
  const { preview, follow, goBack, close } = previews
  const kind = ENTITY_KINDS[entity.kind]
  const summary = summarizeEntity(data, entity)
  const hasTrail = (preview?.trail.length ?? 0) > 1
  return (
    <div className={`preview-body ${preview?.motion ?? 'in'}`} key={entityKey(entity)}>
      <header>
        {hasTrail ? (
          <button type="button" className="icon-button" aria-label="Back to the preview before" onClick={goBack}>
            <Icon name="back" size={16} />
          </button>
        ) : (
          <span className="preview-icon">
            <Icon name={kind.icon} size={16} />
          </span>
        )}
        <span>
          <small>{kind.label}</small>
          <strong>{summary?.title ?? 'Not available'}</strong>
        </span>
      </header>
      {summary === null ? (
        <p>It was removed, or it isn’t shared with you.</p>
      ) : (
        <>
          <div className="preview-lead">
            {summary.state}
            <p>{summary.about}</p>
          </div>
          <dl className="facts">
            {summary.facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {summary.related.length > 0 && (
            <ul className="links">
              {summary.related.map((related) => (
                <li key={entityKey(related.entity)}>
                  <button type="button" onClick={() => follow(related.entity)}>
                    <span>{related.label}</span>
                    {related.state}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {entity.kind === 'pull-request' ? (
            <a className="button" href={entity.url} target="_blank" rel="noopener noreferrer">
              <Icon name="open" size={16} />
              Open on GitHub
            </a>
          ) : (
            <button
              type="button"
              className="button"
              onClick={() => {
                close()
                onOpen(entity)
              }}
            >
              Open details
            </button>
          )}
          <p className="preview-freshness">
            <Glyph tone={summary.freshness.tone} size={11} />
            {summary.freshness.text}
          </p>
        </>
      )}
    </div>
  )
}

export function EntityPreview({ onOpen }: { onOpen: (selection: Selection) => void }): ReactNode {
  const previews = useEntityPreviews()
  useMentionGestures(previews)
  const { preview } = previews
  const card = useRef<HTMLDivElement>(null)
  const entity = preview?.trail.at(-1)
  const isSheet = preview?.opener === 'touch'

  useLayoutEffect(() => {
    const element = card.current
    if (element === null || preview === null) {
      return
    }
    // The top layer keeps the card out of every clipped pane.
    if (!element.matches(':popover-open')) {
      element.showPopover()
    }
    if (!isSheet) {
      placeBeside(element, preview)
    }
    const focusIsLost = !element.contains(document.activeElement)
    if (preview.opener !== 'pointer' && focusIsLost) {
      element.focus({ preventScroll: true })
    }
  }, [isSheet, preview])

  if (preview === null || entity === undefined) {
    return null
  }
  return (
    <div
      ref={card}
      className={isSheet ? 'preview sheet' : 'preview'}
      popover="manual"
      role="dialog"
      aria-label={`${ENTITY_KINDS[entity.kind].label} preview`}
      tabIndex={-1}
    >
      <PreviewBody entity={entity} previews={previews} onOpen={onOpen} />
    </div>
  )
}
