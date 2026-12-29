import type { ReactNode } from 'react'
import type { NameFinder } from './chat-names.js'
import { useConsole } from './console-data.js'
import { mention, type PreviewEntity } from './entity-mention.js'
import { summarizeEntity } from './entity-summary.js'

// Bots write Markdown. This reads the few forms that matter in a chat, and leaves the rest as written.
const FENCE = /^```/
const BULLET = /^\s*[-*•]\s+/
const NUMBER = /^\s*\d+[.)]\s+/
const HEADING = /^#{1,6}\s+/
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/

/** Opens what it names: a page here, or the site it lives on. Resting on it shows a card first. */
function Named({ name, entity }: { name: string; entity: PreviewEntity }): ReactNode {
  const { data, select } = useConsole()
  if (entity.kind !== 'issue' && entity.kind !== 'pull-request') {
    return (
      <button type="button" {...mention(entity)} onClick={() => select(entity)}>
        {name}
      </button>
    )
  }
  const href =
    entity.kind === 'pull-request' ? entity.url : summarizeEntity(data, entity)?.open?.href
  return (
    <a {...mention(entity)} href={href} tabIndex={0} target="_blank" rel="noreferrer noopener">
      {name}
    </a>
  )
}

/** Words with the names in them marked. Null marks none, as while they are still being written. */
export function NamedText({ text, names }: { text: string; names: NameFinder | null }): ReactNode {
  return names === null
    ? text
    : names
        .inText(text)
        .map((part, index) => (typeof part === 'string' ? part : <Named key={index} {...part} />))
}

function Inline({ text, names }: { text: string; names: NameFinder | null }): ReactNode {
  return text.split(INLINE).map((part, index) => {
    if (index % 2 === 0) {
      return <NamedText key={index} text={part} names={names} />
    }
    if (part.startsWith('`')) {
      return <code key={index}>{part.slice(1, -1)}</code>
    }
    if (part.startsWith('**')) {
      return (
        <strong key={index}>
          <NamedText text={part.slice(2, -2)} names={names} />
        </strong>
      )
    }
    const [, label = part, href = ''] = /^\[([^\]]+)\]\((.+)\)$/.exec(part) ?? []
    const entity = names?.atLink(href)
    return (
      <a
        key={index}
        {...(entity && mention(entity))}
        href={href}
        target="_blank"
        rel="noreferrer noopener"
      >
        {label}
      </a>
    )
  })
}

type Block = { kind: 'text' | 'code' | 'bullets' | 'numbers' | 'heading'; lines: string[] }

const kindOf = (line: string): Block['kind'] =>
  BULLET.test(line)
    ? 'bullets'
    : NUMBER.test(line)
      ? 'numbers'
      : HEADING.test(line)
        ? 'heading'
        : 'text'

function blocksOf(text: string): Block[] {
  const blocks: Block[] = []
  let isCode = false
  let isNew = true
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) {
      isCode = !isCode
      if (isCode) {
        blocks.push({ kind: 'code', lines: [] })
      }
      isNew = true
    } else if (isCode) {
      blocks.at(-1)?.lines.push(line)
    } else if (line.trim() === '') {
      isNew = true
    } else {
      const kind = kindOf(line)
      const last = blocks.at(-1)
      if (last && last.kind === kind && kind !== 'heading' && (!isNew || kind !== 'text')) {
        last.lines.push(line)
      } else if (
        last &&
        !isNew &&
        kind === 'text' &&
        (last.kind === 'bullets' || last.kind === 'numbers')
      ) {
        last.lines.push(`${last.lines.pop() ?? ''} ${line.trim()}`)
      } else {
        blocks.push({ kind, lines: [line] })
      }
      isNew = false
    }
  }
  return blocks
}

export function ChatWords({ text, names }: { text: string; names: NameFinder | null }): ReactNode {
  return blocksOf(text).map(({ kind, lines }, index) => {
    switch (kind) {
      case 'code':
        return (
          <pre key={index} tabIndex={0}>
            {lines.join('\n')}
          </pre>
        )
      case 'bullets':
      case 'numbers': {
        const List = kind === 'bullets' ? 'ul' : 'ol'
        return (
          <List key={index} className={kind}>
            {lines.map((line, item) => (
              <li key={item}>
                <Inline
                  text={line.replace(kind === 'bullets' ? BULLET : NUMBER, '')}
                  names={names}
                />
              </li>
            ))}
          </List>
        )
      }
      case 'heading':
        return (
          <p key={index}>
            <strong>{lines[0]?.replace(HEADING, '')}</strong>
          </p>
        )
      case 'text':
        return (
          <p key={index}>
            <Inline text={lines.join('\n')} names={names} />
          </p>
        )
    }
  })
}
