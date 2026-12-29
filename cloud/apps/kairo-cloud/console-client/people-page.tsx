import type { ReactNode } from 'react'
import { hostLabel, useConsole } from './console-data.js'
import { Icon, State } from './console-icons.js'
import { NotReported, PageHead, Section } from './page-parts.js'
import { Face } from './pictures.js'

// What the roles will mean. Until then, whoever is in the team can do all of it.
const ROLES = [
  ['See work and figures', 'Every project', 'Their projects', 'Their projects'],
  ['Message bots, answer questions', 'Yes', 'In their projects', 'No'],
  ['Release, and other steps that can’t be undone', 'Yes', 'No, they ask an owner', 'No'],
  ['Turn automations on or off', 'Yes', 'In their projects', 'No'],
  ['Connect a computer', 'Yes', 'Their own', 'No'],
  ['Page insight', 'Yes', 'On what they can see', 'On what they can see'],
  ['Invite people, change roles, connect an AI', 'Yes', 'No', 'No']
] as const

export function PeoplePage(): ReactNode {
  const { viewer, data } = useConsole()
  const name = viewer.name || viewer.email
  const owners = (data.hosts.body?.hosts ?? []).flatMap((host) => host.ownerName ?? [])
  const others = [...new Set(owners)].filter((owner) => owner !== viewer.name)
  const hostsOf = (owner: string): string =>
    (data.hosts.body?.hosts ?? [])
      .filter((host) => host.ownerName === owner && host.revokedAt === null)
      .map(hostLabel)
      .join(', ') || 'None'
  return (
    <>
      <PageHead
        title="People"
        lede={
          others.length === 0
            ? `Only you use ${viewer.team}`
            : `${others.length + 1} people share ${viewer.team}`
        }
        end={
          <>
            <NotReported>Not built yet</NotReported>
            <button type="button" className="button primary" disabled>
              <Icon name="plus" size={15} />
              Invite
            </button>
          </>
        }
      />
      <div className="people">
        <div className="people-head">
          <span>Name</span>
          <span>Role</span>
          <span>Projects</span>
          <span>Computers</span>
          <span>Last here</span>
        </div>
        {[name, ...others].map((person, index) => (
          <Person
            key={person}
            name={person}
            isYou={index === 0}
            computers={hostsOf(index === 0 ? viewer.name : person)}
          />
        ))}
      </div>
      <Section title="What each role can do" note={<NotReported>Not built yet</NotReported>}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th aria-label="What" />
                {['Owner', 'Operator', 'Viewer'].map((role) => (
                  <th key={role} scope="col">
                    {role}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROLES.map(([what, ...can]) => (
                <tr key={what}>
                  <td>
                    <strong>{what}</strong>
                  </td>
                  {can.map((word, index) => (
                    <td key={index}>{word}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="A computer stays with its owner">
        <p>
          Whoever connects a computer decides what can be done on it from here. Kairo Cloud can
          never do more than that computer allows.
        </p>
      </Section>
    </>
  )
}

function Person({
  name,
  isYou,
  computers
}: {
  name: string
  isYou: boolean
  computers: string
}): ReactNode {
  return (
    <div className="table-row person">
      <span className="person-name">
        <Face name={name} size={26} isYou={isYou} isHere={isYou} />
        <span>
          <strong>
            {name}
            {isYou && <small> you</small>}
          </strong>
          <small>{isYou ? 'Password and code' : 'Has connected a computer'}</small>
        </span>
      </span>
      <span>{isYou ? 'Owner' : 'Member'}</span>
      <span>Every project</span>
      <span>{computers}</span>
      <span>{isYou ? <State tone="good">Now</State> : <small>Not reported yet</small>}</span>
    </div>
  )
}
