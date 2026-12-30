import type { Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import { chooseOnboardingAgentSurface } from '../desktop/renderer-probes/onboarding-navigation'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { focusActiveTerminalInput, waitForActivePanePtyId } from '../terminal/input/terminal'
import {
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from '../terminal/layout/terminal-pane-operations'
import { getTerminalContent } from '../terminal/layout/terminal-pane-identity'
import {
  configureGoldenStubAgent,
  getGoldenStubAgentLaunchEnv,
  GOLDEN_STUB_EXIT_MARKER,
  GOLDEN_STUB_READY_MARKER
} from './golden-stub-agent'

test.use({
  dismissOnboarding: false,
  seedTestRepo: false,
  launchEnv: getGoldenStubAgentLaunchEnv(),
  screenshot: 'off',
  trace: { mode: 'retain-on-failure', screenshots: false, snapshots: false }
})

async function completeOnboarding(page: Page): Promise<void> {
  const footer = page.locator('[data-onboarding-modal] footer')
  const heading = page.locator('[data-onboarding-modal]').getByRole('heading').first()
  for (let step = 0; step < 5; step += 1) {
    const title = await heading.innerText()
    await footer.getByRole('button', { name: /^Continue\b/ }).click()
    if (/Set up notifications/i.test(title)) {
      break
    }
    await expect(heading).not.toHaveText(title)
  }
  await expect(page.locator('[data-onboarding-overlay]')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: /Add a project/i })).toHaveCount(0)
}

async function assertSettingsBoundary(page: Page): Promise<void> {
  const { before, after, consent } = await page.evaluate(async () => {
    const before = (await window.api.settings.get()).telemetry!
    const after = await window.api.settings.set({
      telemetry: {
        ...before,
        installId: 'renderer',
        optedIn: false,
        onboardingAgentSurfaceCohort: 'control'
      },
      theme: 'dark'
    })
    await window.api.telemetrySetOptIn(false)
    return { before, after, consent: (await window.api.settings.get()).telemetry }
  })
  expect(after.theme).toBe('dark')
  expect(after.telemetry).toEqual(before)
  // Kairo ships with application telemetry unconfigured, so telemetrySetOptIn is a no-op.
  expect(consent).toMatchObject({
    installId: before.installId,
    onboardingAgentSurfaceCohort: 'treatment',
    optedIn: before.optedIn
  })
}

async function assertHydrationGuard(page: Page): Promise<void> {
  const before = await page.evaluate(() => window.api.onboarding.get())
  await page.keyboard.press('Escape')
  const skipDialog = page.getByRole('dialog', { name: 'Skip onboarding?' })
  const skip = skipDialog.getByRole('button', { name: 'Skip', exact: true })
  await expect(skip).toBeVisible()
  // Null settings and the Skip click share one task so the guard is what refuses the click.
  const settingsAfterSkip = await page.evaluate(() => {
    const store = window.__store!
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
    ).find((candidate) => candidate.textContent === 'Skip')
    store.setState({ settings: null })
    button?.click()
    return store.getState().settings
  })
  expect(settingsAfterSkip).toBeNull()
  await expect(skipDialog).toHaveCount(0)
  await expect(page.getByText('Could not load your settings.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  expect(await page.evaluate(() => window.__store!.getState().settings)).toBeNull()
  expect(await page.evaluate(() => window.api.onboarding.get())).toEqual(before)
  await page.keyboard.press('Escape')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')

  expect(await page.evaluate(() => window.api.onboarding.get())).toEqual(before)
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(
    page.locator('[data-onboarding-modal]').getByRole('radio', { name: /^Chat\b/ })
  ).toHaveAttribute('aria-checked', 'true')
}

async function assertPreferenceWriteFailure(page: Page): Promise<void> {
  const onboarding = await page.evaluate(() => window.api.onboarding.get())
  await page.evaluate(() => {
    const store = window.__store!
    const { updateSettingsOrThrow } = store.getState()
    store.setState({
      updateSettingsOrThrow: async (updates, onAcknowledged) => {
        if (updates.agentDefaultSurface === 'chat') {
          store.setState({ updateSettingsOrThrow })
          throw new Error('Isolated test preference write failure')
        }
        await updateSettingsOrThrow(updates, onAcknowledged)
      }
    })
  })
  await page.getByRole('button', { name: 'Set up later' }).click()
  await expect(page.getByText('Could not save progress', { exact: true })).toBeVisible()
  await expect(
    page.locator('[data-onboarding-modal]').getByRole('radio', { name: /^Chat\b/ })
  ).toHaveAttribute('aria-checked', 'true')
  expect(await page.evaluate(() => window.api.onboarding.get())).toEqual(onboarding)
}

async function sendFirstTask(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  expect(
    await page.evaluate(() => {
      const { activeWorktreeId, folderWorkspaces, repos } = window.__store!.getState()
      return { activeWorktreeId, folderWorkspaces: folderWorkspaces.length, repos: repos.length }
    })
  ).toEqual({ activeWorktreeId: null, folderWorkspaces: 0, repos: 0 })
  const tour = page.locator('[data-contextual-tour-panel="unified-sidebar"]')
  await expect(tour.getByRole('heading', { name: 'Pick your sidebar view' })).toBeVisible()
  await tour.locator('[data-contextual-tour-dismiss]').click()
  await expect(tour).toHaveCount(0)
  await page.locator('[contenteditable="true"], textarea').filter({ visible: true }).first().click()
  await page.keyboard.type('Say hello')
  await page.keyboard.press('Enter')
}

async function assertLiveThreadTerminal(orcaPage: Page) {
  expect(await orcaPage.evaluate(() => window.__store!.getState().repos.length)).toBe(0)
  await waitForActiveWorktree(orcaPage)
  await ensureTerminalVisible(orcaPage, 30_000)
  await waitForActiveTerminalManager(orcaPage, 30_000)
  const ptyId = await waitForActivePanePtyId(orcaPage, 30_000)
  await expect.poll(() => orcaPage.evaluate((id) => window.api.pty.hasPty(id), ptyId)).toBe(true)
  await waitForTerminalOutput(orcaPage, GOLDEN_STUB_READY_MARKER, 30_000)
  await focusActiveTerminalInput(orcaPage)
  await orcaPage.keyboard.type('exit')
  await orcaPage.keyboard.press('Enter')
  await waitForTerminalOutput(orcaPage, GOLDEN_STUB_EXIT_MARKER, 30_000)

  const marker = `orca-e2e-fresh-${Date.now()}`
  await focusActiveTerminalInput(orcaPage)
  await orcaPage.keyboard.type(`echo ${marker}`)
  await orcaPage.keyboard.press('Enter')
  await expect
    .poll(async () => (await getTerminalContent(orcaPage)).split(marker).length - 1, {
      message: 'marker should appear in both the echoed command and command output'
    })
    .toBeGreaterThanOrEqual(2)

  const begin = `orca-cwd-begin-${Date.now()}`
  const end = `orca-cwd-end-${Date.now()}`
  await focusActiveTerminalInput(orcaPage)
  await orcaPage.keyboard.type(`echo "${begin}$(pwd)${end}"`)
  await orcaPage.keyboard.press('Enter')
  await expect
    .poll(
      async () => {
        const content = await getTerminalContent(orcaPage)
        return [...content.matchAll(new RegExp(`${begin}(.*?)${end}`, 'gs'))].some((match) =>
          /[\\/]threads[\\/][0-9a-f-]{36}$/i.test(match[1].replace(/[\r\n]/g, '').trim())
        )
      },
      { message: 'fresh terminal should start in the folder of a thread without a project' }
    )
    .toBe(true)
}

for (const arm of ['control', 'treatment'] as const) {
  test.describe(arm, () => {
    test.use({ orcaAppExtraEnv: { ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM: arm } })

    test('fresh profile starts its first task without a project @golden', async ({ orcaPage }) => {
      await waitForSessionReady(orcaPage)
      const modal = orcaPage.locator('[data-onboarding-modal]')
      const title = modal.getByRole('heading', { name: 'How do you want to work with agents?' })
      await expect(title).toBeVisible({ timeout: 30_000 })
      await expect(modal.getByText('Pick where new agents open.', { exact: true })).toBeVisible()
      const telemetry = await orcaPage.evaluate(
        async () => (await window.api.settings.get()).telemetry
      )
      expect(telemetry?.onboardingAgentSurfaceCohort).toBe(arm)
      const chat = modal.getByRole('radio', { name: /^Chat\b/ })
      await expect(chat).toHaveAttribute('aria-checked', 'true')
      const surfaceBefore = await orcaPage.evaluate(
        async () => (await window.api.settings.get()).agentDefaultSurface
      )
      if (arm === 'treatment') {
        await assertHydrationGuard(orcaPage)
        // One radio group: arrows move and select, and Tab leaves the group.
        const terminal = modal.getByRole('radio', { name: /^Terminal\b/ })
        await chat.focus()
        // Held until checked, like a real keypress: Radix moves roving focus a tick later and selects
        // only while the arrow is still down.
        await orcaPage.keyboard.down('ArrowRight')
        await expect(terminal).toBeFocused()
        await expect(terminal).toHaveAttribute('aria-checked', 'true')
        await orcaPage.keyboard.up('ArrowRight')
        await orcaPage.keyboard.down('ArrowLeft')
        await expect(chat).toBeFocused()
        await expect(chat).toHaveAttribute('aria-checked', 'true')
        await orcaPage.keyboard.up('ArrowLeft')
        await orcaPage.keyboard.press('Tab')
        await expect(modal.getByRole('button', { name: 'Set up later' })).toBeFocused()
        await orcaPage.keyboard.press('Tab')
        await expect(modal.getByRole('button', { name: /^Continue\b/ })).toBeFocused()
        await assertPreferenceWriteFailure(orcaPage)
        await chooseOnboardingAgentSurface(orcaPage, 'chat')
        expect(
          await orcaPage.evaluate(async () => (await window.api.settings.get()).agentDefaultSurface)
        ).toBe(surfaceBefore)
        // Jumping back keeps focus on the step bar.
        const surfaceStep = modal.getByRole('button', {
          name: /^Go to onboarding step \d+: Chat or Terminal$/
        })
        await surfaceStep.focus()
        await orcaPage.keyboard.press('Enter')
        await expect(title).toBeVisible()
        await expect(surfaceStep).toBeFocused()
      }
      await chooseOnboardingAgentSurface(orcaPage)
      expect(
        await orcaPage.evaluate(async () => (await window.api.settings.get()).agentDefaultSurface)
      ).toBe(surfaceBefore)
      await configureGoldenStubAgent(orcaPage)
      await modal.getByRole('button', { name: /^Codex\b/ }).click()
      await completeOnboarding(orcaPage)
      await sendFirstTask(orcaPage)
      await assertLiveThreadTerminal(orcaPage)
      if (arm === 'treatment') {
        await assertSettingsBoundary(orcaPage)
      }
    })
  })
}
