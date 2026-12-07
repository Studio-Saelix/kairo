'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Check, Copy, FileText, Pencil } from 'lucide-react'
import { cn } from '@/lib/class-names'

function IconTooltip({
  label,
  forceOpen = false,
  children
}: {
  label: string
  forceOpen?: boolean
  children: ReactNode
}) {
  return (
    <span className="group/tip relative inline-flex">
      {children}
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute right-0 bottom-full z-50 mb-1.5 whitespace-nowrap rounded-md border border-white/12 bg-popover px-2 py-1 text-[11px] font-medium leading-none text-popover-foreground shadow-[var(--shadow-floating)] transition-all duration-150',
          forceOpen
            ? 'translate-y-0 opacity-100'
            : 'translate-y-0.5 opacity-0 group-hover/tip:translate-y-0 group-hover/tip:opacity-100 group-focus-within/tip:translate-y-0 group-focus-within/tip:opacity-100'
        )}
      >
        {label}
      </span>
    </span>
  )
}

export function PageActions({
  githubEditUrl,
  rawMarkdownPath,
  iconOnly = false
}: {
  githubEditUrl: string
  rawMarkdownPath: string
  iconOnly?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  async function copyMarkdown() {
    try {
      const response = await fetch(rawMarkdownPath)
      if (!response.ok) {
        return
      }
      const text = await response.text()
      await navigator.clipboard.writeText(text)
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, 2000)
    } catch {
      // Ignore clipboard failures in restricted browser contexts.
    }
  }

  if (iconOnly) {
    const iconButtonClass =
      'inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

    return (
      <div className="flex items-center gap-0.5">
        <IconTooltip label="Edit on GitHub">
          <a
            href={githubEditUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Edit this page on GitHub"
            className={iconButtonClass}
          >
            <Pencil className="size-3.5" aria-hidden="true" />
          </a>
        </IconTooltip>
        <IconTooltip label={copied ? 'Copied Markdown' : 'Copy as Markdown'} forceOpen={copied}>
          <button
            type="button"
            onClick={copyMarkdown}
            aria-label={copied ? 'Copied Markdown' : 'Copy page as Markdown'}
            className={iconButtonClass}
          >
            {copied ? (
              <Check className="size-3.5 text-emerald-500" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </IconTooltip>
        <IconTooltip label="View raw Markdown">
          <a
            href={rawMarkdownPath}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View raw Markdown"
            className={iconButtonClass}
          >
            <FileText className="size-3.5" aria-hidden="true" />
          </a>
        </IconTooltip>
      </div>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <a
        href={githubEditUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
      >
        <Pencil className="size-3.5 shrink-0" aria-hidden="true" />
        Edit this page on GitHub
      </a>
      <button
        type="button"
        onClick={copyMarkdown}
        className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
      >
        {copied ? (
          <Check className="size-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        {copied ? 'Copied Markdown' : 'Copy page as Markdown'}
      </button>
      <a
        href={rawMarkdownPath}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
      >
        <FileText className="size-3.5 shrink-0" aria-hidden="true" />
        View raw Markdown
      </a>
    </div>
  )
}
