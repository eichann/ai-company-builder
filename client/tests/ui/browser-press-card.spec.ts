// 「ブラウザ操作」's card for a write the person sends from ACB (`confirm: person`; tests/browser-inspection-card-ui.html
// `?frame=1&press=1`). Guards owner decision 12-23 §8-3 (申請を1回の押しで): the card shows every row as sent and is the
// confirmation itself — ［申請する］ reaches main with the registration it shows in one press, no second dialog; ［やめる］
// says no the same way.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const q = (o: Record<string, string> = {}) => (process.env.THEME ? { ...o, theme: process.env.THEME } : o)
const calls = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)

test('one press: ［申請する］ sends the press of the registration it shows, with no second dialog', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1' }))
  const card = page.locator('[data-press-card]')
  await expect(card).toContainText('12,000 円')
  await expect(card.locator('[data-press-item][data-by-ai="true"]')).toContainText('部長')
  await expect(card).toContainText('取り消せません')
  // A value is shown as sent: its line breaks and runs of spaces are kept (never one line that hides a second one).
  await expect(card.locator('[data-press-item] dd').first()).toHaveCSS('white-space', 'pre-wrap')
  expect(await calls(page)).toEqual([])
  await card.getByRole('button', { name: '申請する' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
  await expect(page.locator('[data-press-card]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('［やめる］ says no for the registration it shows; nothing is pressed', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1' }))
  await page.locator('[data-press-card]').getByRole('button', { name: 'やめる' }).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 false'])
  expectNoPageErrors(state)
})
