import type { ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { Icon, KairoMark, type IconName } from './console-icons.js'
import { PHONE_AREAS, RAIL_AREAS, type AreaKey, type Page } from './console-routes.js'
import { useView } from './console-view.js'
import { ProfileItems, ProfileMenu } from './profile-menu.js'
import { questionsOf } from './work-story.js'

type Area = (typeof RAIL_AREAS)[number]

function RailButton({
  area,
  label,
  icon,
  current,
  waiting = 0,
  onOpen
}: {
  area: AreaKey
  label: string
  icon: IconName
  current: boolean
  waiting?: number
  onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className={`rail-button area-${area}`}
      title={label}
      aria-current={current ? 'page' : undefined}
      onClick={onOpen}
    >
      <Icon name={icon} size={19} />
      <span>{label}</span>
      {waiting > 0 && (
        <>
          <b className="rail-count" aria-hidden="true">
            {waiting}
          </b>
          <span className="visually-hidden">, {waiting} to decide</span>
        </>
      )}
    </button>
  )
}

export function Rail({
  page,
  more,
  onArea,
  onMore,
  onSignOut
}: {
  page: Page
  more: boolean
  onArea: (area: Area) => void
  onMore: () => void
  onSignOut: () => void
}): ReactNode {
  const { data } = useConsole()
  const { isSnoozed } = useView()
  const waiting = questionsOf(data).filter(
    (entry) => !isSnoozed(`${entry.machineId}/${entry.id}`)
  ).length
  const isUnderMore = !RAIL_AREAS.slice(0, PHONE_AREAS).some((area) => area.key === page.area)
  return (
    <nav className="rail" aria-label="Areas">
      <div className="rail-mark">
        <KairoMark />
      </div>
      {RAIL_AREAS.map((area) => (
        <RailButton
          key={area.key}
          area={area.key}
          label={area.label}
          icon={area.icon}
          current={area.key === page.area}
          waiting={area.key === 'inbox' ? waiting : 0}
          onOpen={() => onArea(area)}
        />
      ))}
      <div className="rail-end">
        <ProfileMenu page={page} onSignOut={onSignOut} />
      </div>
      <button
        type="button"
        className="rail-button rail-more"
        aria-expanded={more}
        aria-current={isUnderMore ? 'page' : undefined}
        onClick={onMore}
      >
        <Icon name="more" size={19} />
        <span>More</span>
      </button>
    </nav>
  )
}

/** On a phone: the areas with no tab of their own, and the profile. */
export function MoreSheet({
  page,
  onArea,
  onClose,
  onSignOut
}: {
  page: Page
  onArea: (area: Area) => void
  onClose: () => void
  onSignOut: () => void
}): ReactNode {
  return (
    <div className="more-sheet pane" role="group" aria-label="More areas">
      {RAIL_AREAS.slice(PHONE_AREAS).map((area) => (
        <button
          key={area.key}
          type="button"
          aria-current={area.key === page.area ? 'page' : undefined}
          onClick={() => onArea(area)}
        >
          <Icon name={area.icon} />
          <span>{area.label}</span>
        </button>
      ))}
      <ProfileItems page={page} onLeave={onClose} onSignOut={onSignOut} />
    </div>
  )
}
