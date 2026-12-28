import type { ReactNode } from 'react'

// Bots write Markdown. This reads the few forms that matter in a chat, and leaves the rest as written.
const FENCE = /^```/
const BULLET = /^\s*[-*•]\s+/
const NUMBER = /^\s*\d+[.)]\s+/
const HEADING = /^#{1,6}\s+/
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/

function Inline({ text }: { text: string }): ReactNode {
  return text.split(INLINE).map((part, index) => {
    if (index % 2 === 0) {
      return part
    }
    if (part.startsWith('`')) {
      return <code key={index}>{part.slice(1, -1)}</code>
    }
    if (part.startsWith('**')) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }
    const [, label, href] = /^\[([^\]]+)\]\((.+)\)$/.exec(part) ?? []
    return (
      <a key={index} href={href} target="_blank" rel="noreferrer noopener">
        {label}
      </a>
    )
  })
}

type Block = { kind: 'text' | 'code' | 'bullets' | 'numbers' | 'heading'; lines: string[] }

const kindOf = (line: string): Block['kind'] =>
  BULLET.test(line) ? 'bullets' : NUMBER.test(line) ? 'numbers' : HEADING.test(line) ? 'heading' : 'text'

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
      } else if (last && !isNew && kind === 'text' && (last.kind === 'bullets' || last.kind === 'numbers')) {
        last.lines.push(`${last.lines.pop() ?? ''} ${line.trim()}`)
      } else {
        blocks.push({ kind, lines: [line] })
      }
      isNew = false
    }
  }
  return blocks
}

export function ChatWords({ text }: { text: string }): ReactNode {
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
                <Inline text={line.replace(kind === 'bullets' ? BULLET : NUMBER, '')} />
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
            <Inline text={lines.join('\n')} />
          </p>
        )
    }
  })
}
