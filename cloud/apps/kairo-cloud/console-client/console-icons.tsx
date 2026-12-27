import type { ReactNode } from 'react'

const PATHS = {
  overview: 'M4 13a8 8 0 0 1 16 0M12 13l4-4M4 17h16',
  cloud: 'M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 11 3.6 3.6 0 0 0 7 18z',
  hosts: 'M4 5h16v10H4zM9 19h6M12 15v4',
  connectors: 'M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5',
  deliveries: 'M4 7h11M4 12h7M4 17h11M16 9l4 3-4 3',
  artifacts: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h4',
  audit: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4',
  account: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M5 20c0-4 3-5.5 7-5.5s7 1.5 7 5.5',
  appearance: 'M12 4a8 8 0 1 0 0 16zM12 4a8 8 0 0 1 0 16',
  bots: 'M5 9h14v10H5zM12 9V5M9 13.5v1M15 13.5v1M2.5 13v3M21.5 13v3',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M20 20l-4.5-4.5',
  board: 'M5 4h4v16H5zM10.5 4h4v10h-4zM16 4h4v13h-4z',
  inbox: 'M4 13l3-8h10l3 8v6H4zM4 13h5l1.5 2.5h3L15 13h5',
  automations: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 8v4l3 2',
  work: 'M5 6h14M5 12h14M5 18h8',
  pullRequest: 'M7 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M7 8.5v7M7 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M17 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M17 15.5V9a3 3 0 0 0-3-3h-2',
  more: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z',
  sidebar: 'M4 5h16v14H4zM9.5 5v14',
  close: 'M6 6l12 12M18 6L6 18',
  back: 'M15 6l-6 6 6 6',
  chevron: 'M9 6l6 6-6 6',
  open: 'M9 5H5v14h14v-4M13 5h6v6M19 5l-8 8',
  signOut: 'M9 5H5v14h4M13 8l4 4-4 4M17 12H9'
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 18 }: { name: IconName; size?: number }): ReactNode {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}

export type Tone = 'good' | 'away' | 'warn' | 'bad' | 'done' | 'quiet' | 'wait' | 'todo'

// One shape per state, so none of them leans on colour alone.
const GLYPHS: Record<Tone, ReactNode> = {
  good: <circle cx="7" cy="7" r="3.5" className="fill" />,
  away: <circle cx="7" cy="7" r="5.5" className="stroke" strokeDasharray="2.3 2.02" />,
  warn: <path d="M7 .8 13.2 7 7 13.2.8 7z" className="fill" />,
  bad: <path d="m3 3 8 8M11 3l-8 8" className="stroke heavy" />,
  done: <path d="m2.5 7.4 3 3L11.5 4" className="stroke heavy" />,
  quiet: <path d="M3.5 7h7" className="stroke" />,
  wait: (
    <>
      <circle cx="7" cy="7" r="5" className="stroke" />
      <path d="M7 2a5 5 0 0 0 0 10z" className="fill" />
    </>
  ),
  todo: <circle cx="7" cy="7" r="5" className="stroke" />
}

export function Glyph({ tone, size = 14 }: { tone: Tone; size?: number }): ReactNode {
  return (
    <svg className={`glyph ${tone}`} width={size} height={size} viewBox="0 0 14 14" aria-hidden="true">
      {GLYPHS[tone]}
    </svg>
  )
}

export function State({ tone, children }: { tone: Tone; children: ReactNode }): ReactNode {
  return (
    <span className={`state ${tone}`}>
      <Glyph tone={tone} />
      {children}
    </span>
  )
}

export function KairoMark({ height = 19 }: { height?: number }): ReactNode {
  return (
    <svg className="mark" height={height} viewBox="0 0 218 165" fill="none" role="img" aria-label="Kairo Cloud">
      <g transform="translate(7 7)">
        <path
          d="M27 82C41 61 73 42 108 24 141 7 173 4 190 18"
          stroke="currentColor"
          strokeWidth="7"
          strokeLinecap="round"
          opacity=".45"
        />
        <g fill="currentColor">
          <path d="M66 22h30v89l-30 34z" />
          <path d="m109 87 72 52h-42l-47-34z" opacity=".6" />
          <path d="m66 105 69-62h38L66 145z" />
        </g>
        <g className="orbit">
          <path
            d="M27 82C1 112 9 132 40 132c35 1 89-24 127-58 24-22 38-43 23-56"
            stroke="currentColor"
            strokeWidth="8"
            strokeLinecap="round"
          />
          <circle cx="190" cy="18" r="11" fill="currentColor" />
        </g>
      </g>
    </svg>
  )
}
