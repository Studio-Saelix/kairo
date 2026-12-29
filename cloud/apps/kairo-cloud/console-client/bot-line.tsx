import type { ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { Icon } from './console-icons.js'
import { Monogram } from './pictures.js'
import { botsOf, openWorkOf } from './work-data.js'

/** A bot as a row that opens its chat. */
export function BotLine({ machineId, botId }: { machineId: string; botId: string }): ReactNode {
  const { data, openChat } = useConsole()
  const view = botsOf(data).find((bot) => bot.machineId === machineId && bot.id === botId)
  const now = openWorkOf(data, machineId, botId)[0]?.title ?? view?.word
  return (
    <div className="rows">
      <button
        type="button"
        className="row row-bot"
        onClick={() => openChat({ machineId, id: botId })}
      >
        <Monogram name={view?.name ?? 'Bot'} tone={view?.tone ?? 'quiet'} />
        <span>
          <strong>{view?.name ?? 'A bot'}</strong>
          <small>{now}</small>
        </span>
        <Icon name="chevron" size={16} />
      </button>
    </div>
  )
}
