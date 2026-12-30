import type { Selection } from './console-data.js'

const ATTRIBUTE = 'data-mention'

// Only what a page names in passing has a preview: a row of its own already opens its details.
export type PreviewEntity =
  | Extract<Selection, { kind: 'host' | 'bot' | 'work' }>
  // The issue behind a piece of work, by that work.
  | { kind: 'issue'; machineId: string; id: string }
  // A pull request, on the work that reports it.
  | { kind: 'pull-request'; machineId: string; id: string; url: string }
export type Mention = Readonly<{ entity: PreviewEntity; element: HTMLElement }>

export function mention(entity: PreviewEntity): { className: string; [ATTRIBUTE]: string } {
  return { className: 'mention', [ATTRIBUTE]: JSON.stringify(entity) }
}

// A row is one button laid over its text, so a name inside it is looked up from the button.
export function mentionFrom(target: EventTarget | null): Mention | null {
  if (!(target instanceof Element)) {
    return null
  }
  const selector = `[${ATTRIBUTE}]`
  const element =
    target.closest<HTMLElement>(selector) ??
    target.closest('button')?.querySelector<HTMLElement>(selector)
  const stored = element?.getAttribute(ATTRIBUTE)
  if (!element || !stored) {
    return null
  }
  const entity: PreviewEntity = JSON.parse(stored)
  return { element, entity }
}

export function mentionUnder(event: PointerEvent): Mention | null {
  const found = mentionFrom(event.target)
  if (found === null) {
    return null
  }
  const box = found.element.getBoundingClientRect()
  const isInside =
    event.clientX >= box.left &&
    event.clientX <= box.right &&
    event.clientY >= box.top &&
    event.clientY <= box.bottom
  return isInside ? found : null
}

export function entityKey(entity: PreviewEntity): string {
  switch (entity.kind) {
    case 'host':
      return `host/${entity.machineId}`
    case 'bot':
      return `bot/${entity.machineId}/${entity.botId}`
    case 'work':
    case 'issue':
      return `${entity.kind}/${entity.machineId}/${entity.id}`
    case 'pull-request':
      return `pull-request/${entity.machineId}/${entity.id}/${entity.url}`
  }
}
