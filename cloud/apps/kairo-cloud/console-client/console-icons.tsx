import type { ReactNode } from 'react'

const PATHS = {
  overview: 'M4 13a8 8 0 0 1 16 0M12 13l4-4M4 17h16',
  inbox: 'M4 13l2.5-8h11L20 13v6H4zM4 13h5l1.5 2.5h3L15 13h5',
  board: 'M4 6h5M12 12h8M4 12h3M15 18h5M4 18h6M9 4v4M9.5 10v4M12.5 16v4',
  bots: 'M5 9h14v10H5zM12 9V5M9 13.5v1M15 13.5v1M2.5 13v3M21.5 13v3',
  automations: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 8v4.5l3 2',
  insights: 'M5 19V11M10 19V5M15 19v-6M20 19V8',
  cloud: 'M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 11 3.6 3.6 0 0 0 7 18z',
  hosts: 'M4 5h16v10H4zM9 19h6M12 15v4',
  connectors: 'M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5',
  deliveries: 'M4 7h11M4 12h7M4 17h11M16 9l4 3-4 3',
  artifacts: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h4',
  audit: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4',
  people:
    'M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M3 20c0-4 2.5-5.5 6-5.5s6 1.5 6 5.5M16 5.5a3.2 3.2 0 0 1 0 6M17.5 14.8c2.3.6 3.5 2.2 3.5 5.2',
  account: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  appearance: 'M12 4a8 8 0 1 0 0 16zM12 4a8 8 0 0 1 0 16',
  alerts: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M20 20l-4.5-4.5',
  more: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z',
  sidebar: 'M4 5h16v14H4zM9.5 5v14',
  close: 'M6 6l12 12M18 6L6 18',
  back: 'M19 12H5M11 6l-6 6 6 6',
  chevron: 'M9 6l6 6-6 6',
  signOut: 'M9 5H5v14h4M13 8l4 4-4 4M17 12H9',
  chat: 'M4 5h16v11H10l-4 3.5V16H4z',
  list: 'M4 7h16M4 12h16M4 17h16',
  goal: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  snooze: 'M12 6a7 7 0 1 0 0 14 7 7 0 0 0 0-14M12 10v3.5l2 1.5M4 6l3-2.5M20 6l-3-2.5',
  wait: 'M7 4h10M7 20h10M8 4c0 5 8 6 8 8s-8 3-8 8M16 4c0 5-8 6-8 8s8 3 8 8',
  event: 'M13 3 6 13h5l-1 8 7-10h-5z',
  hook: 'M8 5v8a4 4 0 0 0 8 0v-1M8 5 6 7M8 5l2 2',
  send: 'M12 19V6M6 11.5 12 5.5l6 6',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  play: 'M8 5.5v13l11-6.5z',
  pause: 'M9 6v12M15 6v12',
  plus: 'M12 5v14M5 12h14',
  key: 'M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8M11 12.5 20 4M16.5 7.5l2.5 2.5M14 10l1.5 1.5',
  open: 'M9 5H5v14h14v-4M13 5h6v6M19 5l-8 8',
  pullRequest:
    'M7 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M7 8.5v7M7 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M17 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M17 15.5V9a3 3 0 0 0-3-3h-2',
  stop: 'M8 8h8v8H8z',
  copy: 'M8 3.5h9.5a3 3 0 0 1 3 3V16h-2V7A1.5 1.5 0 0 0 17 5.5H8zM5.5 8H14a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z',
  tool: 'M14.5 6.5a4 4 0 0 0-5 5L5 16v3h3l4.500-4.500a4 4 0 0 0 5-5L15 12l-3-3z',
  work: 'M5 6h14M5 12h14M5 18h8'
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 18 }: { name: IconName; size?: number }): ReactNode {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}

export type Tone = 'good' | 'working' | 'away' | 'warn' | 'bad' | 'done' | 'quiet' | 'wait' | 'todo'

// One shape per state, so none of them leans on colour alone.
const GLYPHS: Record<Tone, ReactNode> = {
  good: <circle cx="7" cy="7" r="3.5" className="fill" />,
  working: (
    <>
      <circle cx="7" cy="7" r="5.5" className="stroke" />
      <circle cx="7" cy="7" r="2.5" className="fill" />
    </>
  ),
  away: <circle cx="7" cy="7" r="5.5" className="stroke" strokeDasharray="2.3 2.02" />,
  warn: <path d="M7 .8 13.2 7 7 13.2.8 7z" className="fill" />,
  bad: <path d="m3 3 8 8M11 3l-8 8" className="stroke heavy" />,
  done: <path d="m2.5 7.4 3 3L11.5 4" className="stroke heavy" />,
  quiet: <path d="M3.5 7h7" className="stroke" />,
  wait: (
    <>
      <circle cx="7" cy="7" r="5.5" className="stroke" />
      <path d="M5.4 4.9v4.2M8.6 4.9v4.2" className="stroke" />
    </>
  ),
  todo: <circle cx="7" cy="7" r="3.5" className="stroke" />
}

export function Glyph({ tone, size = 14 }: { tone: Tone; size?: number }): ReactNode {
  return (
    <svg
      className={`glyph ${tone}`}
      width={size}
      height={size}
      viewBox="0 0 14 14"
      aria-hidden="true"
    >
      {GLYPHS[tone]}
    </svg>
  )
}

export function WarningSign(): ReactNode {
  return (
    <svg className="glyph warn" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M6.8 2.2a1.4 1.4 0 0 1 2.4 0l5.4 9.6a1.4 1.4 0 0 1-1.2 2.1H2.6a1.4 1.4 0 0 1-1.2-2.1zM8 5.3a.7.7 0 0 0-.7.7v2.9a.7.7 0 0 0 1.4 0V6a.7.7 0 0 0-.7-.7m0 5.1a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6"
        fillRule="evenodd"
        className="fill"
      />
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
    <svg
      className="mark"
      height={height}
      viewBox="0 0 218 165"
      fill="none"
      role="img"
      aria-label="Kairo Cloud"
    >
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
