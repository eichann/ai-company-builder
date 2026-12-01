// Owner FB 2026-12-01 (#54–#56) on 「AIへの相談」 in the real chat panel (tests/chat-header-ui.html?history=automatic&tomari=1):
// consultations the app started and the member never wrote in wait folded under 「AI が自動で進めた相談 N件」, not counted
// in 開いている相談; one whose 来た連絡 is settled goes to 終わったもの by itself; opening one shows a quiet line, never the
// app's instructions to the AI; とまり's row stays at the top while the list scrolls, as one line, with the group headings
// under it. SCREENSHOTS=<dir> shoots the list at the top and scrolled.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const SCREENSHOTS = process.env.SCREENSHOTS
const sidebar = (page: Page) => page.getByRole('complementary', { name: 'AIへの相談' })

async function open(page: Page) {
  await page.setViewportSize({ width: 1280, height: 640 })
  const state = await openPreview(page, 'chat-header', { list: 'open', turn: 'manual', history: 'automatic', tomari: '1' })
  await expect(sidebar(page).locator('[data-tomari-pinned]')).toBeVisible()
  return state
}

test('consultations the AI had alone wait folded under one row, not in 開いている相談; a settled one goes to 終わったもの', async ({ page }) => {
  const state = await open(page)
  const list = sidebar(page)
  const automatic = list.getByRole('button', { name: /^AI が自動で進めた相談/ })
  await expect(automatic).toHaveAttribute('aria-expanded', 'false')
  const opened = list.getByRole('region', { name: '開いている相談' })
  await expect(opened.locator('[data-conversation-id]')).toHaveCount(1)
  await expect(opened.locator('[data-conversation-id="closed-0"]')).toHaveCount(1)
  await expect(opened.getByRole('heading')).toContainText('1件')
  await expect(automatic).toContainText('4件')
  // The first check (after ~10 s) finds 見積のお願い's 来た連絡 settled: its consultation is closed, the history kept.
  await expect(automatic).toContainText('3件', { timeout: 20_000 })
  await automatic.click()
  await expect(automatic).toHaveAttribute('aria-expanded', 'true')
  const group = list.getByRole('region', { name: 'AI が自動で進めた相談' })
  await expect(group.getByRole('button', { name: /打ち合わせ日程のご相談/ })).toBeVisible()
  await expect(group.getByRole('button', { name: /見積のお願い/ })).toHaveCount(0)
  await expect(list.getByRole('region', { name: '終わったもの' }).getByRole('button', { name: /来た連絡「見積のお願い」の判断/ })).toBeAttached()
  expectNoPageErrors(state)
})

test('an automatic consultation shows a quiet line where the app\'s instructions were, never the instructions', async ({ page }) => {
  await open(page)
  await sidebar(page).getByRole('button', { name: /^AI が自動で進めた相談/ }).click()
  await sidebar(page).getByRole('region', { name: 'AI が自動で進めた相談' }).getByRole('button', { name: /打ち合わせ日程のご相談/ }).first().click()
  const shown = page.locator('[data-automatic-start]').locator('visible=true')
  await expect(shown).toHaveText('アプリが自動で始めた相談です')
  await expect(page.getByText(/自動で進めるときの決まり|expectedVersion|inbox_judge/).locator('visible=true')).toHaveCount(0)
})

test('とまり\'s row stays at the top while the list scrolls, as one line, with the group headings under it', async ({ page }) => {
  await open(page)
  const list = sidebar(page).locator('.overflow-y-auto')
  const row = sidebar(page).locator('[data-tomari-pinned]')
  await expect(row).not.toHaveAttribute('data-compact', 'true')
  const fullHeight = (await row.boundingBox())!.height
  if (SCREENSHOTS) await sidebar(page).screenshot({ path: `${SCREENSHOTS}/consultation-list-top.png` })
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(row).toHaveAttribute('data-compact', 'true')
  await expect(row).toBeInViewport()
  const listTop = (await list.boundingBox())!.y
  const stuck = (await row.boundingBox())!
  expect(Math.abs(stuck.y - listTop)).toBeLessThanOrEqual(6)
  expect(stuck.height).toBeLessThan(fullHeight)
  // The heading of the group scrolled under sits below the row, not behind it.
  const heading = sidebar(page).getByRole('button', { name: /^終わったもの/ })
  await expect.poll(async () => Math.round((await heading.boundingBox())!.y - (stuck.y + stuck.height))).toBeGreaterThanOrEqual(0)
  await expect(heading).toBeInViewport()
  if (SCREENSHOTS) await sidebar(page).screenshot({ path: `${SCREENSHOTS}/consultation-list-scrolled.png` })
  // Back at the top: the full row again.
  await list.evaluate(el => { el.scrollTop = 0 })
  await expect(row).not.toHaveAttribute('data-compact', 'true')
  await row.click()
  await expect(row).toHaveAttribute('aria-current', 'page')
})
