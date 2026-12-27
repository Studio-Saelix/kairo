import type { ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { PageHead, Section } from './page-parts.js'
import { SKY_THEMES, themeForHour, type Glass, type Look, type Mode, type SkyTheme } from './sky-themes.js'

export function AccountPage({ onSignOut }: { onSignOut: () => void }): ReactNode {
  const { viewer } = useConsole()
  return (
    <>
      <PageHead title="Your account" />
      <Section title="Signed in as">
        <dl className="facts wide">
          {viewer.name.length > 0 && (
            <div>
              <dt>Name</dt>
              <dd>{viewer.name}</dd>
            </div>
          )}
          <div>
            <dt>Email</dt>
            <dd>{viewer.email}</dd>
          </div>
          <div>
            <dt>Team</dt>
            <dd>{viewer.team}</dd>
          </div>
          <div>
            <dt>Role</dt>
            <dd>{viewer.operator ? 'Operator, sees the state of this server' : 'Member'}</dd>
          </div>
          <div>
            <dt>Session</dt>
            <dd>Ends 12 hours after you signed in</dd>
          </div>
        </dl>
        <button type="button" className="button" onClick={onSignOut}>
          Sign out
        </button>
      </Section>
    </>
  )
}

function Choice<Value extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  onChange: (value: Value) => void
}): ReactNode {
  return (
    <fieldset className="choice">
      <legend>{label}</legend>
      <div>
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={label}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

const MODES: readonly { value: Mode; label: string }[] = [
  { value: 'system', label: 'Like the system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]
const GLASS: readonly { value: Glass; label: string }[] = [
  { value: 'quiet', label: 'Quiet' },
  { value: 'full', label: 'Full' },
  { value: 'off', label: 'Off' }
]

function Swatch({ theme }: { theme: SkyTheme }): ReactNode {
  return (
    <svg className="swatch" viewBox="0 0 4 1" preserveAspectRatio="none" aria-hidden="true">
      {theme.stops.map((stop, index) => (
        <rect key={stop} x={index} width="1.02" height="1" fill={stop} />
      ))}
    </svg>
  )
}

export function AppearancePage({
  look,
  onChange
}: {
  look: Look
  onChange: (change: Partial<Look>) => void
}): ReactNode {
  const current = look.followHour ? themeForHour().id : look.theme
  return (
    <>
      <PageHead title="Appearance" lede="Kept in this browser." />
      <Section title="Light and glass">
        <div className="choices">
          <Choice label="Brightness" value={look.mode} options={MODES} onChange={(mode) => onChange({ mode })} />
          <Choice label="Glass" value={look.glass} options={GLASS} onChange={(glass) => onChange({ glass })} />
        </div>
      </Section>
      {(['Kairo', 'Sky hours', 'Altitude'] as const).map((set) => (
        <Section
          key={set}
          title={set}
          note={
            set === 'Sky hours' ? (
              <label className="check">
                <input
                  type="checkbox"
                  checked={look.followHour}
                  onChange={(event) => onChange({ followHour: event.target.checked })}
                />
                Follow the hour
              </label>
            ) : undefined
          }
        >
          <div className="themes" role="group" aria-label={`${set} themes`}>
            {SKY_THEMES.filter((theme) => theme.set === set).map((theme) => (
              <button
                key={theme.id}
                type="button"
                aria-pressed={theme.id === current}
                onClick={() => onChange({ theme: theme.id, followHour: false })}
              >
                <Swatch theme={theme} />
                <span>{theme.name}</span>
                <small>{theme.at}</small>
              </button>
            ))}
          </div>
        </Section>
      ))}
    </>
  )
}
