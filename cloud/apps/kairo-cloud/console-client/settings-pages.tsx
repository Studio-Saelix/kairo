import type { ReactNode } from 'react'
import { countedHosts, hostLabel, useConsole } from './console-data.js'
import { Icon } from './console-icons.js'
import { ago } from './console-text.js'
import { NotReported, PageHead, Section, Segmented, Switch } from './page-parts.js'
import {
  SKY_THEMES,
  themeForHour,
  type Glass,
  type Look,
  type Mode,
  type SkyTheme
} from './sky-themes.js'

function Setting({
  title,
  about,
  end
}: {
  title: string
  about: ReactNode
  end?: ReactNode
}): ReactNode {
  return (
    <div className="row row-pair">
      <span>
        <strong>{title}</strong>
        <small>{about}</small>
      </span>
      {end}
    </div>
  )
}

export function AccountPage({ onSignOut }: { onSignOut: () => void }): ReactNode {
  const { viewer, data, select } = useConsole()
  return (
    <>
      <PageHead
        title="Your account"
        lede="How you sign in, and where you are signed in"
        end={
          <button type="button" className="button" onClick={onSignOut}>
            <Icon name="signOut" size={15} />
            Sign out
          </button>
        }
      />
      <Section title="Ways to sign in">
        <div className="rows wide">
          <Setting title="Password and authenticator code" about={`As ${viewer.email}`} />
          <Setting
            title="Passkeys"
            about="Sign in with this device"
            end={<NotReported>Not built yet</NotReported>}
          />
          <Setting
            title="Recovery codes"
            about="For a lost phone"
            end={<NotReported>Not built yet</NotReported>}
          />
        </div>
      </Section>
      <Section title="Signed in on">
        <div className="rows wide">
          <Setting
            title="This browser"
            about="Ends 12 hours after you signed in"
            end={<small className="never">You are here</small>}
          />
          {(countedHosts(data) ?? []).map((host) => (
            <Setting
              key={host.machineId}
              title={`Kairo on ${hostLabel(host)}`}
              about={
                host.lastHeardAt === null
                  ? 'Not heard from yet'
                  : `${host.online ? 'Connected' : 'Last heard'}, ${ago(host.lastHeardAt)}`
              }
              end={
                <button
                  type="button"
                  className="button"
                  onClick={() => select({ kind: 'host', machineId: host.machineId })}
                >
                  Sign out
                </button>
              }
            />
          ))}
        </div>
      </Section>
    </>
  )
}

const MODES: readonly { value: Mode; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' }
]
const GLASS: readonly { value: Glass; label: string }[] = [
  { value: 'quiet', label: 'Quiet' },
  { value: 'full', label: 'Full' },
  { value: 'off', label: 'Off' }
]
const SETS = [
  ['Kairo', 'Default'],
  ['Sky hours', 'Sky hours'],
  ['Altitude', 'Altitude']
] as const

function Swatch({ theme }: { theme: SkyTheme }): ReactNode {
  return (
    <i
      style={{
        background:
          theme.set === 'Kairo'
            ? 'linear-gradient(100deg, #d3ece8, #dfe5f5 40%, #067f7b 60%, #0c0d0d 60%)'
            : `linear-gradient(180deg, ${theme.stops.join(', ')})`
      }}
      aria-hidden="true"
    />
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
      <PageHead title="Appearance" />
      <div className="rows wide">
        <Setting
          title="Mode"
          about="Every preset has a light and a dark version"
          end={
            <Segmented
              label="Mode"
              value={look.mode}
              options={MODES}
              onChange={(mode) => onChange({ mode })}
            />
          }
        />
        <Setting
          title="Glass"
          about="Quiet keeps the sky at the edges. Full lets it through the panels"
          end={
            <Segmented
              label="Glass"
              value={look.glass}
              options={GLASS}
              onChange={(glass) => onChange({ glass })}
            />
          }
        />
        <Setting
          title="Follow the time of day"
          about="Moves through the ten Sky hours presets"
          end={
            <Switch
              on={look.followHour}
              label="Follow the time of day"
              onChange={() => onChange({ followHour: !look.followHour })}
            />
          }
        />
      </div>
      {SETS.map(([set, title]) => (
        <Section key={set} title={title}>
          <div className="themes" role="group" aria-label={title}>
            {SKY_THEMES.filter((theme) => theme.set === set).map((theme) => (
              <button
                key={theme.id}
                type="button"
                className="theme"
                aria-pressed={theme.id === current}
                onClick={() => onChange({ theme: theme.id, followHour: false })}
              >
                <Swatch theme={theme} />
                <strong>{theme.name}</strong>
                <small>{theme.at || 'Default'}</small>
              </button>
            ))}
          </div>
        </Section>
      ))}
    </>
  )
}

const ALERTS = [
  ['Alert me on this device', 'On an iPhone, add Kairo Cloud to the Home Screen first'],
  ['Only when a bot needs me', 'Leaves out finished work'],
  ['Only when I’m away from the desktop', 'The host knows if Kairo is in use'],
  ['Sound', 'Uses this device’s own sound']
] as const

export function AlertsPage(): ReactNode {
  return (
    <>
      <PageHead
        title="Alerts"
        lede="Browser alerts on this device"
        end={<NotReported>Not built yet</NotReported>}
      />
      <div className="rows wide">
        {ALERTS.map(([title, about]) => (
          <Setting
            key={title}
            title={title}
            about={about}
            end={<Switch on={false} label={title} disabled onChange={() => {}} />}
          />
        ))}
      </div>
    </>
  )
}

const READS = [
  ['Figures on the open page', 'Counts, times, tokens and costs, already added up', 'Always'],
  ['Names', 'Of projects, objectives, bots and Miotsu issues', 'Your choice'],
  ['Text from bot chats', 'Off unless you want answers about what was said', 'Your choice'],
  [
    'Code, files, keys and sign-in details',
    'Kairo Cloud doesn’t hold your code, and never passes on the rest',
    'Never'
  ]
] as const
const DOES = [
  [
    'Answer questions and write reports',
    'Reports are saved to Artifacts when you say so',
    'Always'
  ],
  ['Suggest a message to a bot', 'It opens in that bot’s chat, and you send it', 'Your choice'],
  ['Act by itself', 'It doesn’t message bots, answer their questions or change anything', 'Never']
] as const

function Promises({ list }: { list: readonly (readonly [string, string, string])[] }): ReactNode {
  return (
    <div className="rows wide">
      {list.map(([title, about, when]) => (
        <Setting
          key={title}
          title={title}
          about={about}
          end={<small className="never">{when}</small>}
        />
      ))}
    </div>
  )
}

export function PageInsightPage(): ReactNode {
  return (
    <>
      <PageHead
        title="Page insight"
        lede="Kairo Cloud’s own AI: how it is connected, what it reads and what it may do"
        end={<NotReported>Not built yet</NotReported>}
      />
      <Section title="Connection">
        <div className="panel-block">
          <div className="switch-line">
            <Switch on={false} label="Page insight" disabled onChange={() => {}} />
            <span>Off. Pages still show what is worth knowing, because that needs no AI</span>
          </div>
        </div>
      </Section>
      <Section title="What it may read">
        <Promises list={READS} />
      </Section>
      <Section title="What it may do">
        <Promises list={DOES} />
      </Section>
    </>
  )
}
