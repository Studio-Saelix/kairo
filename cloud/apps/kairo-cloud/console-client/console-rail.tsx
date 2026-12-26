import type { ReactNode } from 'react'
import { Icon, KairoMark, type IconName } from './console-icons.js'
import { PAGES, PHONE_TABS, RAIL_AREAS, type Page } from './console-routes.js'
import { ProfileMenu } from './profile-menu.js'

function RailButton({
  icon,
  label,
  current,
  expanded,
  onOpen
}: {
  icon: IconName
  label: string
  current: boolean
  expanded?: boolean
  onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className="rail-button"
      title={label}
      aria-current={current ? 'page' : undefined}
      aria-expanded={expanded}
      onClick={onOpen}
    >
      <Icon name={icon} size={19} />
      <span>{label}</span>
    </button>
  )
}

export function Rail({
  page,
  more,
  onArea,
  onPage,
  onMore,
  onSignOut
}: {
  page: Page
  more: boolean
  onArea: (area: (typeof RAIL_AREAS)[number]) => void
  onPage: (path: string) => void
  onMore: () => void
  onSignOut: () => void
}): ReactNode {
  return (
    <nav className="rail" aria-label="Areas">
      <div className="rail-mark">
        <KairoMark />
      </div>
      <div className="rail-areas">
        {RAIL_AREAS.map((entry) => (
          <RailButton
            key={entry.key}
            icon={entry.icon}
            label={entry.label}
            current={entry.key === page.area}
            onOpen={() => onArea(entry)}
          />
        ))}
      </div>
      <div className="rail-tabs">
        {PAGES.filter((entry) => PHONE_TABS.includes(entry.path)).map((entry) => (
          <RailButton
            key={entry.path}
            icon={entry.icon}
            label={entry.title}
            current={entry.path === page.path}
            onOpen={() => onPage(entry.path)}
          />
        ))}
        <RailButton
          icon="more"
          label="More"
          current={!PHONE_TABS.includes(page.path)}
          expanded={more}
          onOpen={onMore}
        />
      </div>
      <ProfileMenu page={page} onSignOut={onSignOut} />
    </nav>
  )
}
