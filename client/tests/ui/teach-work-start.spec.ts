// ［仕事を AI に教える］ on an empty consultation (features/browser-show/TeachWorkStart.tsx, owner 2026-12-25).
// Protects: the press only fills the input — what was typed there stays, nothing is sent until the member sends;
// owners and administrators see it, a member (or an owner with no site to use) does not.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const entry = (page: Page) => page.getByRole('button', { name: '仕事を AI に教える' })
const composer = (page: Page) => page.locator('[data-composer-drop]').locator('visible=true')
const chatRequests = (page: Page) => page.evaluate(() =>
  (window as unknown as { __acbChat: { requests: { path: string }[] } }).__acbChat.requests.filter(r => r.path === '/api/chat').length)

test('the press puts one sentence under what was typed, and only the member sends it', async ({ page }) => {
  const state = await openPreview(page, 'chat-header', { teach: 'owner', turn: 'manual' })
  await expect(entry(page)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('empty.png') })
  await composer(page).locator('.cm-content[role="textbox"]').click()
  await page.keyboard.insertText('書きかけの文')
  await entry(page).click()
  await expect(composer(page)).toContainText('仕事を教えたいです。')
  await expect(composer(page)).toContainText('書きかけの文')
  // Long enough for a send to have left.
  await page.waitForTimeout(1_000)
  expect(await chatRequests(page)).toBe(0)

  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(() => chatRequests(page)).toBe(1)
  await expect(entry(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('only an owner or administrator who has a site to use sees it', async ({ page }) => {
  await openPreview(page, 'chat-header', { teach: 'admin' })
  await expect(entry(page)).toBeVisible()
  await entry(page).click()
  await page.screenshot({ path: test.info().outputPath('filled.png') })
  for (const query of [{ teach: 'member', sites: '1' }, { teach: 'owner', sites: '0' }]) {
    await openPreview(page, 'chat-header', query)
    await expect(page.locator('[data-teach-work-start]')).toBeAttached()
    await page.waitForTimeout(500)
    await expect(entry(page)).toHaveCount(0)
  }
})
