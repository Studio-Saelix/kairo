import { describe, expect, it } from 'vitest'
import { CONSOLE_CLIENT_JS } from './console-assets.js'

// The console has no DOM dependency and no build step; this minimum implements only the handful of
// operations the dialog script uses, so the two actions are exercised as behaviour rather than text.
type FakeElement = {
  id: string
  textContent: string
  hidden: boolean
  disabled: boolean
  value: string
  open: boolean
  focused: boolean
  attributes: Record<string, string>
  listeners: Record<string, (event?: { preventDefault?: () => void }) => void>
  addEventListener(type: string, listener: (event?: { preventDefault?: () => void }) => void): void
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  querySelector(selector: string): FakeElement | null
  querySelectorAll(selector: string): FakeElement[]
  closest(selector: string): FakeElement | null
  showModal(): void
  close(): void
  focus(): void
}

function element(options: {
  id?: string
  attributes?: Record<string, string>
  children?: Record<string, FakeElement | FakeElement[]>
  parent?: FakeElement
  value?: string
  hidden?: boolean
}): FakeElement {
  const attributes = options.attributes ?? {}
  const node: FakeElement = {
    id: options.id ?? '',
    textContent: '',
    hidden: options.hidden ?? false,
    disabled: false,
    value: options.value ?? '',
    open: false,
    focused: false,
    attributes,
    listeners: {},
    addEventListener(type, listener) {
      node.listeners[type] = listener
    },
    getAttribute(name) {
      return attributes[name] ?? null
    },
    setAttribute(name, value) {
      attributes[name] = value
    },
    querySelector(selector) {
      const found = (options.children ?? {})[selector]
      return Array.isArray(found) ? (found[0] ?? null) : (found ?? null)
    },
    querySelectorAll(selector) {
      const found = (options.children ?? {})[selector]
      if (found === undefined) return []
      return Array.isArray(found) ? found : [found]
    },
    closest() {
      return options.parent ?? null
    },
    showModal() {
      node.open = true
    },
    close() {
      node.open = false
    },
    focus() {
      node.focused = true
    }
  }
  return node
}

type FetchCall = { url: string; init: RequestInit }

function fakeDocument(options: {
  meta: FakeElement
  dialog: FakeElement
  form: FakeElement
  opener: FakeElement
}): { doc: Record<string, unknown>; live: FakeElement; status: FakeElement } {
  const status = element({})
  const row = element({ children: { '[data-row-status]': status } })
  const live = element({ id: 'console-live' })
  const doc = {
    querySelector(selector: string) {
      if (selector === 'meta[name="csrf-token"]') return options.meta
      if (selector.startsWith('[data-dialog-open="')) return options.opener
      return null
    },
    querySelectorAll(selector: string) {
      if (selector === '[data-dialog-open]') return [options.opener]
      if (selector === '[data-dialog-close]') return []
      if (selector === 'form[data-console-action]') return [options.form]
      return []
    },
    getElementById(id: string) {
      if (id === options.dialog.id) return options.dialog
      if (id === 'console-live') return live
      if (id === 'artifact-row-0' || id === 'host-row-0') return row
      return null
    }
  }
  return { doc, live, status }
}

type ClientApi = {
  initConsole(doc: unknown, fetchImpl: unknown): void
  messageFor(code: string): string
  submitAction(
    fetchImpl: unknown,
    options: { url: string; csrfToken: string; totp: string }
  ): Promise<{ ok: boolean; code?: string; message?: string; retryable?: boolean }>
}

function loadClient(): ClientApi {
  new Function(CONSOLE_CLIENT_JS)()
  return (globalThis as unknown as { KairoConsole: ClientApi }).KairoConsole
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('console dialog client', () => {
  for (const action of [
    {
      name: 'delete',
      url: '/admin/api/artifacts/slug/delete',
      row: 'artifact-row-0',
      success: 'Artifact deleted.'
    },
    {
      name: 'revoke',
      url: '/admin/api/machines/machine-a/revoke',
      row: 'host-row-0',
      success: 'Machine revoked.'
    }
  ] as const) {
    it(`opens the ${action.name} dialog, sends the code with the CSRF header and shows the result inline`, async () => {
      const client = loadClient()
      const calls: FetchCall[] = []
      const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
        calls.push({ url, init })
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }

      const meta = element({ attributes: { name: 'csrf-token', content: 'csrf-value' } })
      const input = element({ value: '123456' })
      const errorBox = element({ hidden: true })
      const retry = element({})
      const dialog = element({ id: `${action.name}-dialog` })
      const form = element({
        attributes: {
          action: action.url,
          'data-row': action.row,
          'data-success-status': 'Done',
          'data-success-message': action.success
        },
        children: {
          'input[name="totp"]': input,
          '[data-action-error]': errorBox,
          '[data-action-retry]': retry
        },
        parent: dialog
      })
      const opener = element({ attributes: { 'data-dialog-open': dialog.id } })
      const { doc, live, status } = fakeDocument({ meta, dialog, form, opener })

      client.initConsole(doc, fetchImpl)
      opener.listeners.click?.()
      expect(dialog.open).toBe(true)

      form.listeners.submit?.({ preventDefault() {} })
      await flush()

      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe(action.url)
      const headers = calls[0]?.init.headers as Record<string, string>
      expect(headers['x-kairo-csrf']).toBe('csrf-value')
      expect(headers['content-type']).toBe('application/json')
      expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ totp: '123456' })

      expect(dialog.open).toBe(false)
      expect(opener.disabled).toBe(true)
      expect(status.textContent).toBe('Done')
      expect(live.textContent).toBe(action.success)
      expect(form.getAttribute('aria-busy')).toBe('false')
    })
  }

  it('refuses to send without an authenticator code', async () => {
    const client = loadClient()
    let called = false
    const fetchImpl = async (): Promise<Response> => {
      called = true
      return new Response('{}', { status: 200 })
    }
    const input = element({ value: '   ' })
    const errorBox = element({ hidden: true })
    const dialog = element({ id: 'dialog' })
    const form = element({
      attributes: { action: '/admin/api/artifacts/slug/delete' },
      children: {
        'input[name="totp"]': input,
        '[data-action-error]': errorBox,
        '[data-action-retry]': element({})
      },
      parent: dialog
    })
    const { doc } = fakeDocument({
      meta: element({ attributes: { content: 'csrf-value' } }),
      dialog,
      form,
      opener: element({})
    })
    client.initConsole(doc, fetchImpl)

    form.listeners.submit?.({ preventDefault() {} })
    await flush()

    expect(called).toBe(false)
    expect(errorBox.hidden).toBe(false)
    expect(errorBox.textContent).toContain('Enter your authenticator code')
    expect(input.focused).toBe(true)
  })

  it('turns a rejected action into a readable message and a retry', async () => {
    const client = loadClient()
    const fetchImpl = async (): Promise<Response> =>
      new Response(JSON.stringify({ error: 'step_up_invalid' }), {
        status: 403,
        headers: { 'content-type': 'application/json' }
      })
    const input = element({ value: '000000' })
    const errorBox = element({ hidden: true })
    const dialog = element({ id: 'dialog' })
    dialog.open = true
    const form = element({
      attributes: { action: '/admin/api/machines/machine-a/revoke' },
      children: {
        'input[name="totp"]': input,
        '[data-action-error]': errorBox,
        '[data-action-retry]': element({})
      },
      parent: dialog
    })
    const { doc } = fakeDocument({
      meta: element({ attributes: { content: 'csrf-value' } }),
      dialog,
      form,
      opener: element({})
    })
    client.initConsole(doc, fetchImpl)

    form.listeners.submit?.({ preventDefault() {} })
    await flush()

    expect(errorBox.hidden).toBe(false)
    expect(errorBox.textContent).toContain('not valid any more')
    expect(input.value).toBe('000000')
    expect(dialog.open).toBe(true)
  })

  it('reports a network failure without emptying the row', async () => {
    const result = await loadClient().submitAction(
      async () => {
        throw new Error('offline')
      },
      { url: '/admin/api/artifacts/slug/delete', csrfToken: 'csrf', totp: '123456' }
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Could not reach the console')
    expect(result.retryable).toBe(true)
  })
})
