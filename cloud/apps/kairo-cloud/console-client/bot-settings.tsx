import type { ConsoleBot } from '@orca-cloud/connector-contract'
import { useEffect, useEffectEvent, useState, type FormEvent, type ReactNode } from 'react'
import { AwayNote, Problem, useAction } from './action-parts.js'
import { useConsole, type Bot } from './console-data.js'

const NOTICES: readonly { key: keyof ConsoleBot['notifications']; label: string }[] = [
  { key: 'needsPermission', label: 'When it needs permission' },
  { key: 'taskComplete', label: 'When it finishes something' },
  { key: 'couldNotFinish', label: 'When it couldn’t finish' }
]

function SettingsForm({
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
      ...(NOTICES.every(({ key }) => notifications[key] === opened.notifications[key])
        ? {}
        : { notifications }),
      ...(text === opened.purpose.text
        ? {}
        : { purpose: { text, version: opened.purpose.version } })
    }
    if (isBusy || Object.keys(change).length === 0) {
      onClose()
      return
    }
    const result = await act(
      { do: 'bot.update', botId: bot.botId, ...change },
      { done: 'Saved in Kairo.' }
    )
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
        <button type="submit" className="button primary" disabled={isBusy}>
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

/** What the bot is, read from its own computer each time, so an older copy is never saved over it. */
export function BotSettings({ bot }: { bot: Bot }): ReactNode {
  const { select } = useConsole()
  const { act, isBusy, problem } = useAction(bot.machineId)
  const [opened, setOpened] = useState<ConsoleBot | null>(null)

  const open = async (): Promise<void> => {
    const result = await act({ do: 'bot.open', botId: bot.botId })
    if (result.ok && result.answer.bot) {
      setOpened(result.answer.bot)
    }
  }
  const openFirst = useEffectEvent(open)
  useEffect(() => void openFirst(), [])

  if (opened === null) {
    return (
      <>
        <p className="muted note" role="status">
          {isBusy
            ? 'Reading its settings from its computer.'
            : 'Its settings can be read while its computer is on.'}
        </p>
        <Problem>{problem}</Problem>
        {!isBusy && (
          <button type="button" className="button is-block" onClick={() => void open()}>
            Try again
          </button>
        )}
      </>
    )
  }
  return (
    <SettingsForm
      // Another version starts the form over.
      key={JSON.stringify(opened)}
      bot={bot}
      opened={opened}
      onOpened={setOpened}
      onClose={() => select(null)}
    />
  )
}
