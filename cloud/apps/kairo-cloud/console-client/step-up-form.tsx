import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { submitStepUpAction } from './step-up-action.js'

export function StepUpForm({
  label,
  warning,
  url,
  done,
  onDone
}: {
  label: string
  warning: string
  url: string
  done: string
  onDone?: () => void
}): ReactNode {
  const { viewer, refresh, announce } = useConsole()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (asking) {
      input.current?.focus()
    }
  }, [asking])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) {
      return
    }
    setBusy(true)
    setProblem(null)
    const result = await submitStepUpAction({
      url,
      csrfToken: viewer.csrfToken,
      totp: input.current?.value ?? ''
    })
    setBusy(false)
    if (!result.ok) {
      setProblem(result.message)
      input.current?.focus()
      input.current?.select()
      return
    }
    setAsking(false)
    announce(done)
    onDone?.()
    void refresh()
  }

  if (!asking) {
    return (
      <button type="button" className="button danger-text" onClick={() => setAsking(true)}>
        {label}
      </button>
    )
  }
  return (
    <form className="step-up" onSubmit={(event) => void submit(event)} aria-busy={busy}>
      <p>{warning}</p>
      <label>
        Authenticator code
        <input
          ref={input}
          name="totp"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          aria-invalid={problem !== null}
        />
      </label>
      {problem !== null && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="buttons">
        <button type="submit" className="button danger" disabled={busy}>
          {busy ? 'One moment' : label}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => {
            setAsking(false)
            setProblem(null)
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
