import type { ReactNode } from 'react'
import { useConsole, type Selection } from './console-data.js'
import { Glyph, Icon, State, type Tone } from './console-icons.js'
import { entityKey, type PreviewEntity } from './entity-mention.js'
import { ENTITY_KINDS, summarizeEntity, type EntitySummary } from './entity-summary.js'
import { Monogram } from './pictures.js'
import { STAGES } from './work-stages.js'

function StageLine({ at, last, tone }: { at: number; last: number; tone: Tone }): ReactNode {
  return (
    <div
      className="preview-stages"
      role="img"
      aria-label={`${STAGES[at]}, step ${at + 1} of ${STAGES.length}`}
    >
      {STAGES.map((name, index) => (
        <i
          key={name}
          className={
            index < at ? 'past' : index === at ? `here ${tone}` : index > last ? 'beyond' : ''
          }
        />
      ))}
    </div>
  )
}

function Line({
  onPress,
  children
}: {
  onPress: (() => void) | undefined
  children: ReactNode
}): ReactNode {
  return onPress === undefined ? (
    <p>{children}</p>
  ) : (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  )
}

function Actions({
  entity,
  summary: { open, bot },
  onClose,
  onOpen
}: {
  entity: PreviewEntity
  summary: EntitySummary
  onClose: () => void
  onOpen: (selection: Selection) => void
}): ReactNode {
  const { openChat } = useConsole()
  const isPage = entity.kind !== 'issue' && entity.kind !== 'pull-request'
  return (
    <div className="buttons">
      {open?.href !== undefined && (
        <a className="button primary" href={open.href} target="_blank" rel="noopener noreferrer">
          {open.label}
        </a>
      )}
      {open !== undefined && isPage && (
        <button
          type="button"
          className="button primary"
          onClick={() => {
            onClose()
            onOpen(entity)
          }}
        >
          {open.label}
        </button>
      )}
      {bot !== undefined && (
        <button
          type="button"
          className="button"
          onClick={() => {
            onClose()
            openChat(bot)
          }}
        >
          <Icon name="chat" size={15} />
          {entity.kind === 'bot' ? 'Message' : `Message ${bot.name}`}
        </button>
      )}
    </div>
  )
}

export function EntityCard({
  entity,
  motion,
  onFollow,
  onBack,
  onClose,
  onOpen
}: {
  entity: PreviewEntity
  motion: 'in' | 'onward' | 'back'
  onFollow: (entity: PreviewEntity) => void
  onBack: (() => void) | undefined
  onClose: () => void
  onOpen: (selection: Selection) => void
}): ReactNode {
  const { data } = useConsole()
  const kind = ENTITY_KINDS[entity.kind]
  const summary = summarizeEntity(data, entity)
  return (
    <div className={`preview-body ${motion}`}>
      <header>
        {onBack !== undefined ? (
          <button
            type="button"
            className="icon-button"
            aria-label="Back to the preview before"
            onClick={onBack}
          >
            <Icon name="back" size={16} />
          </button>
        ) : entity.kind === 'bot' && summary !== null ? (
          <Monogram name={summary.title} />
        ) : (
          <span className="preview-icon">
            <Icon name={kind.icon} size={17} />
          </span>
        )}
        <span>
          <small>{summary?.kind ?? kind.label}</small>
          <strong>{summary?.title ?? 'Not available'}</strong>
        </span>
      </header>
      {summary === null ? (
        <p>It was removed, or it isn’t shared with you.</p>
      ) : (
        <>
          <div className="preview-lead">
            <State tone={summary.state.tone}>{summary.state.word}</State>
            {summary.line !== undefined && <p>{summary.line}</p>}
          </div>
          {summary.stages !== undefined && (
            <StageLine {...summary.stages} tone={summary.state.tone} />
          )}
          <dl>
            {summary.facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {summary.related.length > 0 && (
            <ul>
              {summary.related.map(({ entity: next, label, tone, word }) => (
                <li key={next === undefined ? word : entityKey(next)}>
                  <Line onPress={next === undefined ? undefined : () => onFollow(next)}>
                    <Glyph tone={tone} size={12} />
                    <span>{label}</span>
                    <small>{word}</small>
                  </Line>
                </li>
              ))}
            </ul>
          )}
          <Actions entity={entity} summary={summary} onClose={onClose} onOpen={onOpen} />
          <p className="preview-freshness">
            <Glyph tone={summary.freshness.tone} size={11} />
            {summary.freshness.text}
          </p>
        </>
      )}
    </div>
  )
}
