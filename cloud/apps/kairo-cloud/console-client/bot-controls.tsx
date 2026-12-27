import type { ConsoleBot } from '@orca-cloud/connector-contract'
import { useState, type FormEvent, type ReactNode } from 'react'
import { AwayNote, Problem, SentLately, useAction } from './action-parts.js'
import { whyNoActions } from './console-actions.js'
import { hostState, useConsole, type Bot } from './console-data.js'

const NOTICES: readonly { key: keyof ConsoleBot['notifications']; label: string }[] = [
  { key: 'needsPermission', label: 'When it needs permission' },
  { key: 'taskComplete', label: 'When it finishes something' },
  { key: 'couldNotFinish', label: 'When it couldn’t finish' }
]

function MessageForm({ bot }: { bot: Bot }): ReactNode {
  const { act, isBusy, problem } = useAction(bot.machineId)
  const send = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const form = event.currentTarget
    const text = String(new FormData(form).get('text') ?? '').trim()
    if (isBusy || text === '') {
      return
    }
    const result = await act({ do: 'bot.message', botId: bot.botId, text }, { done: `${bot.name} has your message.` })
    if (result.ok) {
      form.reset()
    }
  }
  return (
    <form className="ask" onSubmit={(event) => void send(event)} aria-busy={isBusy}>
      <label className="field">
        Message {bot.name}
        <textarea name="text" rows={3} maxLength={8000} required />
      </label>
      <p className="fine-print">It goes to the bot’s Chat. Its reply shows in Kairo, not here yet.</p>
      <AwayNote machineId={bot.machineId} isHeld />
      <Problem>{problem}</Problem>
      <button type="submit" className="button" disabled={isBusy}>
        {isBusy ? 'One moment' : 'Send'}
      </button>
    </form>
  )
}

function BotSettings({
  bot,
  opened,
  onOpened,
  onClose
}: {
  bot: Bot
  opened: ConsoleBot
  onOpened: (bot: ConsoleBot) => void
  onClose: () => void
}): ReactNode {
  const { act, isBusy, problem } = useAction(bot.machineId)
  const [newer, setNewer] = useState<ConsoleBot | null>(null)

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name') ?? '').trim()
    const text = String(form.get('purpose') ?? '').replaceAll('\r\n', '\n')
    const notifications = {
      needsPermission: form.has('needsPermission'),
      taskComplete: form.has('taskComplete'),
      couldNotFinish: form.has('couldNotFinish')
    }
    const change = {
      ...(name === opened.name ? {} : { name }),
      ...(NOTICES.every(({ key }) => notifications[key] === opened.notifications[key]) ? {} : { notifications }),
      ...(text === opened.purpose.text ? {} : { purpose: { text, version: opened.purpose.version } })
    }
    if (isBusy || Object.keys(change).length === 0) {
      onClose()
      return
    }
    const result = await act({ do: 'bot.update', botId: bot.botId, ...change }, { done: 'Saved in Kairo.' })
    if (result.ok) {
      onClose()
    } else if (result.answer.bot) {
      setNewer(result.answer.bot)
    }
  }

  return (
    <form className="ask" onSubmit={(event) => void save(event)} aria-busy={isBusy}>
      <label className="field">
        Name
        <input name="name" type="text" defaultValue={opened.name} maxLength={64} required />
      </label>
      <fieldset>
        <legend>Tell me in Kairo</legend>
        {NOTICES.map(({ key, label }) => (
          <label key={key} className="check">
            <input type="checkbox" name={key} defaultChecked={opened.notifications[key]} />
            {label}
          </label>
        ))}
      </fieldset>
      <label className="field">
        What it’s for, and how it works
        <textarea name="purpose" rows={12} maxLength={50_000} defaultValue={opened.purpose.text} />
      </label>
      <AwayNote machineId={bot.machineId} isHeld />
      <Problem>{problem}</Problem>
      <div className="buttons">
        <button type="submit" className="button" disabled={isBusy}>
          {isBusy ? 'One moment' : 'Save'}
        </button>
        {newer !== null && (
          <button type="button" className="button" onClick={() => onOpened(newer)}>
            Show what Kairo has now
          </button>
        )}
        <button type="button" className="button plain" disabled={isBusy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  )
}

export function BotControls({ bot, isPaused }: { bot: Bot; isPaused: boolean }): ReactNode {
  const { data } = useConsole()
  const { act, isBusy, problem } = useAction(bot.machineId)
  const [opened, setOpened] = useState<ConsoleBot | null>(null)
  const why = whyNoActions(data, bot.machineId)
  if (why !== null) {
    return <p className="fine-print">{why}</p>
  }
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === bot.machineId)
  const isAway = host === undefined || hostState(host) !== 'online'
  const pause = { do: 'bot.pause', botId: bot.botId, paused: !isPaused } as const

  const open = async (): Promise<void> => {
    const result = await act({ do: 'bot.open', botId: bot.botId })
    if (result.ok && result.answer.bot) {
      setOpened(result.answer.bot)
    }
  }

  if (opened !== null) {
    return (
      <BotSettings
        // Another version starts the form over.
        key={JSON.stringify(opened)}
        bot={bot}
        opened={opened}
        onOpened={setOpened}
        onClose={() => setOpened(null)}
      />
    )
  }
  return (
    <>
      <MessageForm bot={bot} />
      <div className="buttons">
        <button
          type="button"
          className="button"
          disabled={isBusy}
          onClick={() => void act(pause, { done: isPaused ? `${bot.name} is back on.` : `${bot.name} is paused.` })}
        >
          {isPaused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" className="button" disabled={isBusy || isAway} onClick={() => void open()}>
          Settings
        </button>
      </div>
      {isAway && <p className="fine-print">Its settings can be opened while its computer is on.</p>}
      <Problem>{problem}</Problem>
      <SentLately machineId={bot.machineId} target={bot.botId} />
    </>
  )
}
