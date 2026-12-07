'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'

export type TocHeading = {
  id: string
  title: string
  depth: number
}

type RailSegment = {
  id: string
  top: number
  bottom: number
  x: number
}

type RailGeometry = {
  path: string
  height: number
  segments: RailSegment[]
}

const RAIL_X_TOP = 1
const RAIL_X_NESTED = 13
// Slightly below headings' md:scroll-mt-24 (96px) landing line so clicking an anchor
// never leaks the previous section into the active range.
const VIEWPORT_TOP_OFFSET = 112
const VIEWPORT_BOTTOM_INSET = 64

import { PageActions } from './PageActions'

function measureRailGeometry(container: HTMLElement): RailGeometry | null {
  const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[data-toc-id]'))
  if (links.length === 0) {
    return null
  }

  const segments: RailSegment[] = []
  for (const link of links) {
    const id = link.dataset.tocId
    if (!id) {
      continue
    }
    const styles = window.getComputedStyle(link)
    const paddingTop = Number.parseFloat(styles.paddingTop) || 0
    const paddingBottom = Number.parseFloat(styles.paddingBottom) || 0
    const top = link.offsetTop + paddingTop
    const bottom = Math.max(top, link.offsetTop + link.offsetHeight - paddingBottom)
    const depth = Number.parseInt(link.dataset.depth ?? '2', 10)
    const x = depth >= 3 ? RAIL_X_NESTED : RAIL_X_TOP
    segments.push({ id, top, bottom, x })
  }

  const first = segments[0]
  const last = segments.at(-1)
  if (!first || !last) {
    return null
  }

  const commands: string[] = [`M${first.x} ${first.top}`, `L${first.x} ${first.bottom}`]
  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i]
    commands.push(`L${seg.x} ${seg.top}`, `L${seg.x} ${seg.bottom}`)
  }

  return {
    path: commands.join(' '),
    height: Math.ceil(last.bottom),
    segments
  }
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

export function TableOfContents({
  headings,
  githubEditUrl,
  rawMarkdownPath
}: {
  headings: TocHeading[]
  githubEditUrl: string
  rawMarkdownPath: string
}) {
  const filtered = useMemo(() => headings.filter((h) => h.depth >= 2 && h.depth <= 3), [headings])
  const [activeIds, setActiveIds] = useState<string[]>(() => (filtered[0] ? [filtered[0].id] : []))
  const [rail, setRail] = useState<RailGeometry | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const railRafRef = useRef(0)

  useEffect(() => {
    const listEl = listRef.current
    if (!listEl || filtered.length === 0) {
      return
    }

    const updateRail = () => {
      railRafRef.current = 0
      const measured = measureRailGeometry(listEl)
      setRail((prev) => {
        if (!measured) {
          return null
        }
        if (prev && prev.path === measured.path && prev.height === measured.height) {
          return prev
        }
        return measured
      })
    }

    const scheduleMeasure = () => {
      if (railRafRef.current === 0) {
        railRafRef.current = window.requestAnimationFrame(updateRail)
      }
    }

    scheduleMeasure()
    const observer = new ResizeObserver(scheduleMeasure)
    observer.observe(listEl)
    if (document.fonts?.ready) {
      void document.fonts.ready.then(scheduleMeasure)
    }

    return () => {
      if (railRafRef.current !== 0) {
        window.cancelAnimationFrame(railRafRef.current)
        railRafRef.current = 0
      }
      observer.disconnect()
    }
  }, [filtered])

  useEffect(() => {
    if (filtered.length === 0) {
      return
    }
    const elements = filtered
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null)
    if (elements.length === 0) {
      return
    }

    let rafId = 0
    const computeActive = () => {
      rafId = 0
      const tops = elements.map((el) => el.getBoundingClientRect().top)
      const topEdge = VIEWPORT_TOP_OFFSET
      const bottomEdge = Math.max(topEdge + 120, window.innerHeight - VIEWPORT_BOTTOM_INSET)

      const visible: string[] = []
      for (let i = 0; i < elements.length; i += 1) {
        const start = tops[i]
        const end = i < tops.length - 1 ? tops[i + 1] : Number.POSITIVE_INFINITY
        if (end > topEdge && start < bottomEdge) {
          visible.push(elements[i].id)
        }
      }

      const nearBottom =
        document.documentElement.scrollHeight - (window.scrollY + window.innerHeight) <= 24
      const lastEl = elements.at(-1)
      if (nearBottom && lastEl && !visible.includes(lastEl.id)) {
        visible.push(lastEl.id)
      }

      let nextIds = visible
      if (nextIds.length === 0) {
        const firstEl = elements[0]
        if (tops[0] >= bottomEdge && firstEl) {
          nextIds = [firstEl.id]
        } else if (lastEl) {
          nextIds = [lastEl.id]
        }
      }

      setActiveIds((prev) => (arraysEqual(prev, nextIds) ? prev : nextIds))
    }

    const onScroll = () => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(computeActive)
      }
    }

    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll, { passive: true })
    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId)
      }
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [filtered])

  const activeSet = useMemo(() => new Set(activeIds), [activeIds])

  const thumbRange = useMemo(() => {
    if (!rail || rail.segments.length === 0) {
      return { top: 0, bottom: 0 }
    }
    let top = Number.POSITIVE_INFINITY
    let bottom = 0
    for (const seg of rail.segments) {
      if (activeSet.has(seg.id)) {
        if (seg.top < top) {
          top = seg.top
        }
        if (seg.bottom > bottom) {
          bottom = seg.bottom
        }
      }
    }
    if (!Number.isFinite(top)) {
      const first = rail.segments[0]
      return first ? { top: first.top, bottom: first.bottom } : { top: 0, bottom: 0 }
    }
    return { top, bottom }
  }, [rail, activeSet])

  useEffect(() => {
    const container = scrollContainerRef.current
    const firstActiveId = activeIds[0]
    const lastActiveId = activeIds.at(-1)
    if (!container || !firstActiveId || !lastActiveId) {
      return
    }
    const firstLink = container.querySelector<HTMLElement>(
      `[data-toc-id="${CSS.escape(firstActiveId)}"]`
    )
    const lastLink = container.querySelector<HTMLElement>(
      `[data-toc-id="${CSS.escape(lastActiveId)}"]`
    )
    if (!firstLink || !lastLink) {
      return
    }
    const containerRect = container.getBoundingClientRect()
    const firstRect = firstLink.getBoundingClientRect()
    const lastRect = lastLink.getBoundingClientRect()
    // Scroll only the TOC container directly; scrollIntoView can interrupt window anchor scrolling.
    if (firstRect.top < containerRect.top + 24) {
      const targetTop = Math.max(0, container.scrollTop + (firstRect.top - containerRect.top) - 24)
      container.scrollTo({ top: targetTop, behavior: 'smooth' })
    } else if (lastRect.bottom > containerRect.bottom - 24) {
      const targetTop = container.scrollTop + (lastRect.bottom - containerRect.bottom) + 24
      container.scrollTo({ top: targetTop, behavior: 'smooth' })
    }
  }, [activeIds])

  return (
    <aside
      aria-label="On this page"
      className="docs-toc-aside sticky top-24 hidden max-h-[calc(100vh-7rem)] w-56 shrink-0 self-start xl:flex xl:flex-col"
    >
      <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {filtered.length > 0 ? 'On this page' : 'This page'}
        </span>
        <PageActions githubEditUrl={githubEditUrl} rawMarkdownPath={rawMarkdownPath} iconOnly />
      </div>

      {filtered.length > 0 && (
        <div
          ref={scrollContainerRef}
          className="docs-toc-scroll min-h-0 flex-1 overflow-y-auto pb-8 pe-2"
        >
          <div ref={listRef} className="relative flex flex-col">
            {rail && (
              <>
                <svg
                  aria-hidden="true"
                  className="docs-toc-rail"
                  height={rail.height}
                  width={15}
                  viewBox={`0 0 15 ${rail.height}`}
                >
                  <path d={rail.path} />
                </svg>
                <svg
                  aria-hidden="true"
                  className="docs-toc-rail docs-toc-thumb"
                  height={rail.height}
                  width={15}
                  viewBox={`0 0 15 ${rail.height}`}
                  style={{
                    clipPath: `polygon(0 ${thumbRange.top}px, 100% ${thumbRange.top}px, 100% ${thumbRange.bottom}px, 0 ${thumbRange.bottom}px)`
                  }}
                >
                  <path d={rail.path} />
                </svg>
              </>
            )}
            {filtered.map((heading) => {
              const isActive = activeSet.has(heading.id)
              return (
                <a
                  key={heading.id}
                  href={`#${heading.id}`}
                  data-toc-id={heading.id}
                  data-depth={heading.depth}
                  data-active={isActive ? 'true' : 'false'}
                  aria-current={isActive ? 'location' : undefined}
                  className={cn(
                    'block py-1.5 text-[13px] leading-5 transition-colors duration-150 first-of-type:pt-0 last-of-type:pb-0',
                    heading.depth >= 3 ? 'ps-[26px]' : 'ps-3.5',
                    isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {heading.title}
                </a>
              )
            })}
          </div>
        </div>
      )}
    </aside>
  )
}
