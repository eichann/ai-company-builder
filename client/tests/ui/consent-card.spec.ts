// The chat's 「許可が要ります」 card (tests/consent-card-ui.tsx): nothing starts until the member presses; the press asks for
// exactly the refused permission; ［許可したので、もう一度頼む］ sends their request once.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const asked = (page: Page) => page.evaluate(() => (window as unknown as { consentAsked?: string[][] }).consentAsked ?? [])

test('one card for two refusals: a press opens the consent, one more asks again', async ({ page }) => {
  const state = await openPreview(page, 'consent-card')
  const card = page.getByRole('group', { name: '許可が要ります' })
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('Slack の「返事を送る許可」が要ります')
  await expect(card.getByRole('button')).toHaveText(['ブラウザで許可する'])
  expect(await asked(page)).toEqual([])
  await card.getByRole('button', { name: 'ブラウザで許可する' }).click()
  await expect(card.getByRole('status')).toHaveText('ブラウザで許可の画面を開きました。許可し終えたら、下のボタンを押してください。')
  expect(await asked(page)).toEqual([['co-preview', 'slack', 'reply']])
  await expect(page.locator('[data-said]')).toHaveCount(0)
  await card.getByRole('button', { name: '許可したので、もう一度頼む' }).click()
  await expect(page.locator('[data-said]')).toHaveText(['許可したので、さっきの作業をもう一度してください。'])
  await expect(card.getByRole('button')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the screen cannot be opened: says so and keeps the button', async ({ page }) => {
  const state = await openPreview(page, 'consent-card', { fail: '1' })
  const card = page.getByRole('group', { name: '許可が要ります' })
  await card.getByRole('button', { name: 'ブラウザで許可する' }).click()
  await expect(card.getByRole('alert')).toHaveText('ブラウザを開けませんでした。')
  await expect(card.getByRole('button', { name: 'ブラウザで許可する' })).toBeEnabled()
  expectNoPageErrors(state)
})

test('where nothing can be sent for them: says to ask the AI again', async ({ page }) => {
  const state = await openPreview(page, 'consent-card', { say: '0' })
  const card = page.getByRole('group', { name: '許可が要ります' })
  await card.getByRole('button', { name: 'ブラウザで許可する' }).click()
  await expect(card.getByRole('status')).toContainText('AI にもう一度頼んでください。')
  expectNoPageErrors(state)
})
