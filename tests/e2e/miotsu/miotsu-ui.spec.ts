import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

const TOKEN = process.env.KAIRO_E2E_MIOTSU_TOKEN?.trim()
const WEB_URL = process.env.KAIRO_E2E_MIOTSU_WEB_URL?.trim() ?? 'http://127.0.0.1:18001'
const PROJECT_REF = process.env.KAIRO_E2E_MIOTSU_PROJECT?.trim() ?? 'qa.QA'
const EXISTING_ISSUE = process.env.KAIRO_E2E_MIOTSU_ISSUE?.trim() ?? 'QA-1'

type MiotsuConnectionStatus = {
  installationId: string
  tokenPrefix: string | null
  scopes: readonly string[]
  level: number
}

type MiotsuProject = {
  id: string
  ref?: string | null
  key?: string | null
  name?: string | null
}

test.use({
  orcaAppExtraEnv: { KAIRO_E2E_MIOTSU_STORE: 'memory' },
  // The token is typed into a password field; never let failure artifacts capture it.
  trace: 'off',
  screenshot: 'off',
  video: 'off'
})

test.describe('Miotsu UI acceptance', () => {
  test.skip(!TOKEN, 'KAIRO_E2E_MIOTSU_TOKEN is not set')

  test('connects in Settings and writes through the Miotsu task page', async ({ orcaPage }) => {
    const token = TOKEN
    if (token === undefined) {
      throw new Error('KAIRO_E2E_MIOTSU_TOKEN is required for this test')
    }
    const page = orcaPage
    await page.setViewportSize({ width: 1400, height: 900 })
    await waitForSessionReady(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addStyleTag({
      // Hidden E2E windows can freeze overlay entry animations, leaving Playwright's stability check pending.
      content:
        '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; } [data-slot="dialog-content"][data-state="closed"], [data-slot="dialog-overlay"][data-state="closed"] { display: none !important; }'
    })

    const card = await connectThroughSettings(page, token)
    const connection = await readConnection(page)
    await assertConnectedCard(card, connection)
    await assertTokenAbsentFromRenderer(page, token)

    await openMiotsuTasks(page)
    await selectProject(page, PROJECT_REF)
    const issueDialog = await openIssue(page, EXISTING_ISSUE)
    await exerciseCommentAndTransition(page, issueDialog)

    const createdTitle = `Kairo E2E issue ${Date.now()}`
    await createIssue(page, createdTitle)
    await linkPullRequest(page, createdTitle)
  })
})

async function connectThroughSettings(
  page: Page,
  token: string
): Promise<ReturnType<Page['locator']>> {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsPage()
    state.openSettingsTarget({ pane: 'integrations', repoId: null })
  })

  const card = page.locator('[data-settings-section="integrations-miotsu"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).toContainText('Not connected', { timeout: 30_000 })
  await card.getByRole('button', { name: 'Connect Miotsu', exact: true }).click({ force: true })

  const dialog = page.getByRole('dialog', { name: 'Connect Miotsu' })
  await expect(dialog).toBeVisible()
  const urlInput = dialog.getByLabel('Miotsu URL')
  const tokenInput = dialog.getByLabel('Integration token')
  await expect(urlInput).toBeVisible()
  await expect(tokenInput).toBeVisible()
  const tokenBounds = await tokenInput.boundingBox()
  if (tokenBounds === null) {
    throw new Error('Integration token input has no rendered bounds')
  }
  // A real pointer click lets Chromium hit-test the scrim and form in a hidden window.
  await page.mouse.click(
    tokenBounds.x + tokenBounds.width / 2,
    tokenBounds.y + tokenBounds.height / 2
  )
  await expect(dialog).toBeVisible()
  await expect(tokenInput).toBeFocused()

  await urlInput.fill(WEB_URL)
  await tokenInput.fill(token)
  const connectButton = dialog.getByRole('button', { name: 'Connect', exact: true })
  await expect(connectButton).toBeEnabled()
  await dispatchClick(connectButton)

  // The bench serves its API on another loopback port, so discovery asks for that origin.
  const confirm = dialog.getByRole('button', { name: 'Confirm and connect', exact: true })
  await expect(confirm).toBeVisible({ timeout: 30_000 })
  await dispatchClick(confirm)
  await clearPasswordField(tokenInput)
  await expect(dialog).toBeHidden({ timeout: 60_000 })

  await expect(card).toContainText('Connected', { timeout: 30_000 })
  await expect(dialog.getByLabel('Integration token')).toHaveCount(0)
  return card
}

/** Hidden windows can miss coordinate clicks on portaled dialogs; React still sees a dispatched click. */
async function dispatchClick(locator: ReturnType<Page['locator']>): Promise<void> {
  await locator.evaluate((element) => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

/** Keep the typed secret out of failure artifacts while the connect request is in flight. */
async function clearPasswordField(input: ReturnType<Page['locator']>): Promise<void> {
  await input
    .evaluate((element) => {
      if (!(element instanceof HTMLInputElement)) {
        return
      }
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setValue?.call(element, '')
      element.dispatchEvent(new Event('input', { bubbles: true }))
    })
    .catch(() => undefined)
}

async function readConnection(page: Page): Promise<MiotsuConnectionStatus> {
  const status = await page.evaluate(() => window.api.miotsu.status())
  if (!('ok' in status) || !status.ok) {
    throw new Error(`Miotsu status failed: ${JSON.stringify(status)}`)
  }
  const connection = status.connections[0]
  if (connection === undefined) {
    throw new Error('Miotsu status returned no connection')
  }
  return connection
}

async function assertConnectedCard(
  card: ReturnType<Page['locator']>,
  connection: MiotsuConnectionStatus
): Promise<void> {
  await expect(card).toContainText(connection.installationId.slice(0, 8))
  await expect(card).toContainText(connection.level.toString())
  for (const scope of connection.scopes) {
    await expect(card).toContainText(scope)
  }
  if (connection.tokenPrefix !== null) {
    await expect(card).toContainText(connection.tokenPrefix)
  }
}

async function assertTokenAbsentFromRenderer(page: Page, token: string): Promise<void> {
  const exposure = await page.evaluate((secret) => {
    const state = window.__store!.getState()
    return {
      body: document.body.innerText.includes(secret),
      store: JSON.stringify(state.miotsuConnections).includes(secret),
      settings: JSON.stringify(state.settings).includes(secret),
      local: JSON.stringify({ ...localStorage }).includes(secret),
      session: JSON.stringify({ ...sessionStorage }).includes(secret)
    }
  }, token)
  expect(exposure).toEqual({
    body: false,
    store: false,
    settings: false,
    local: false,
    session: false
  })
}

async function openMiotsuTasks(page: Page): Promise<void> {
  await page.evaluate(() =>
    window
      .__store!.getState()
      .openTaskPage({ taskSource: 'miotsu' }, { recordTasksInteraction: false })
  )
  await expect(page.locator('[data-task-source="miotsu"]')).toHaveAttribute('aria-pressed', 'true')
}

async function selectProject(page: Page, projectRef: string): Promise<void> {
  const project = await findProject(page, projectRef)
  const projectSelect = page.getByRole('combobox').first()
  await expect(projectSelect).toBeEnabled({ timeout: 60_000 })
  const optionName = project.name ?? project.key ?? project.ref ?? project.id
  // The token is project-bound to qa.QA, so the task page preselects it once the catalog loads.
  await expect(projectSelect).toContainText(optionName)
}

async function findProject(page: Page, projectRef: string): Promise<MiotsuProject> {
  const projects = await page.evaluate(async () => {
    const result = await window.api.runtime.call({
      method: 'miotsu.projects.list',
      params: {}
    })
    if (!result.ok) {
      throw new Error(`miotsu.projects.list failed: ${JSON.stringify(result)}`)
    }
    const payload = result.result
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('page' in payload) ||
      typeof payload.page !== 'object' ||
      payload.page === null ||
      !('items' in payload.page) ||
      !Array.isArray(payload.page.items)
    ) {
      throw new Error('miotsu.projects.list returned an unexpected page')
    }
    const items: MiotsuProject[] = []
    for (const item of payload.page.items) {
      if (typeof item !== 'object' || item === null) {
        continue
      }
      const id = 'id' in item && typeof item.id === 'string' ? item.id : null
      if (id === null) {
        continue
      }
      items.push({
        id,
        ref: 'ref' in item && typeof item.ref === 'string' ? item.ref : null,
        key: 'key' in item && typeof item.key === 'string' ? item.key : null,
        name: 'name' in item && typeof item.name === 'string' ? item.name : null
      })
    }
    return items
  })
  const project = projects.find(
    (candidate) =>
      candidate.ref === projectRef || candidate.key === projectRef || candidate.id === projectRef
  )
  if (project === undefined) {
    throw new Error(
      `Project ${projectRef} is not in the Miotsu project catalog: ${projects
        .map((candidate) => candidate.ref ?? candidate.key ?? candidate.id)
        .join(', ')}`
    )
  }
  return project
}

async function openIssue(page: Page, identifier: string): Promise<ReturnType<Page['locator']>> {
  const row = page
    .locator('[data-rail-page]')
    .getByRole('button')
    .filter({ hasText: identifier })
    .first()
  await expect(row).toBeVisible({ timeout: 60_000 })
  await row.click({ force: true })
  const dialog = page.locator('[data-slot="sheet-content"]')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(identifier)
  return dialog
}

async function exerciseCommentAndTransition(
  page: Page,
  dialog: ReturnType<Page['locator']>
): Promise<void> {
  const marker = `kairo-e2e-comment-${Date.now()}`
  await dialog.getByRole('textbox', { name: 'Write a comment…' }).fill(marker)
  await dialog.getByRole('button', { name: 'Comment', exact: true }).click({ force: true })
  await expect(dialog.getByText(marker, { exact: true })).toBeVisible({ timeout: 30_000 })

  const stateSelect = dialog.getByRole('combobox', { name: 'State' })
  const currentState = (await stateSelect.innerText()).trim()
  await stateSelect.click({ force: true })
  const options = page.getByRole('option')
  const names = (await options.allInnerTexts()).map((name) => name.trim())
  const nextState = names.find((name) => name !== currentState)
  if (nextState === undefined) {
    throw new Error(`Miotsu project has no state other than ${currentState}`)
  }
  const targetOption = options.filter({ hasText: nextState }).first()
  await targetOption.dispatchEvent('pointerdown', { pointerType: 'mouse', button: 0 })
  await targetOption.dispatchEvent('pointerup', { pointerType: 'mouse', button: 0 })
  await expect(stateSelect).toContainText(nextState, { timeout: 30_000 })

  await dialog.getByRole('button', { name: 'Refresh Miotsu issue' }).click({ force: true })
  await expect(dialog.getByText(marker, { exact: true })).toHaveCount(1, { timeout: 30_000 })
}

async function createIssue(page: Page, title: string): Promise<void> {
  const dialog = page.locator('[data-slot="sheet-content"]')
  await dialog.getByRole('button', { name: 'Close Miotsu issue' }).click({ force: true })
  await page.getByRole('button', { name: 'New Miotsu issue' }).click({ force: true })

  const createDialog = page.getByRole('dialog', { name: 'New Miotsu issue' })
  await expect(createDialog).toBeVisible()
  await createDialog.getByRole('textbox', { name: 'Title' }).fill(title)
  await createDialog
    .getByRole('button', { name: 'Create issue', exact: true })
    .click({ force: true })
  await expect(createDialog).toBeHidden({ timeout: 30_000 })

  const created = page.locator('[data-slot="sheet-content"]')
  await expect(created).toContainText(title, { timeout: 30_000 })
  await created.getByRole('button', { name: 'Close Miotsu issue' }).click({ force: true })
  await expect(
    page.locator('[data-rail-page]').getByRole('button').filter({ hasText: title }).first()
  ).toBeVisible({ timeout: 30_000 })
}

async function linkPullRequest(page: Page, title: string): Promise<void> {
  const createdRow = page
    .locator('[data-rail-page]')
    .getByRole('button')
    .filter({ hasText: title })
    .first()
  await createdRow.click({ force: true })
  const detail = page.locator('[data-slot="sheet-content"]')
  await expect(detail).toContainText(title)

  const url = 'https://github.com/Studio-Saelix/kairo/pull/1'
  await detail.getByRole('textbox', { name: 'Pull-request URL' }).fill(url)
  await detail.getByRole('button', { name: 'Link', exact: true }).click({ force: true })
  const unlink = detail.getByRole('button', { name: 'Unlink', exact: true })
  const openPullRequest = detail.getByRole('button', { name: 'Open pull request' })
  await expect(unlink).toHaveCount(1, { timeout: 30_000 })
  await expect(openPullRequest).toHaveCount(1)
  await expect(detail.getByText('No pull requests linked.')).toHaveCount(0)

  await detail.getByRole('button', { name: 'Refresh Miotsu issue' }).click({ force: true })
  await expect(unlink).toHaveCount(1, { timeout: 30_000 })
  await expect(openPullRequest).toHaveCount(1)
}
