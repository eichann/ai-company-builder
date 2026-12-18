// 「しまったもの」 (archive memo stage B, chat-ui-and-history.md "The archive"): the row at the bottom of 「AIへの相談」, its
// search-first screen, ［戻す］, opening one (it comes back), 「（前の版）」, the first sweep's one-line notice, and what the
// pane tells main it holds. The real ChatSidebar / ChatPanel on tests/chat-header-ui.tsx (`?archive=1`); main's moves
// are mocked there (tests/auto-archive.test.ts holds main's rules).
import { test, expect, type Page } from '@playwright/test'

type ArchiveCalls = { held: string[][]; restored: string[]; previous: string[] }
const archive = (page: Page) => page.evaluate(() => (window as unknown as { __acbChat: { archive: ArchiveCalls } }).__acbChat.archive)

test('the bottom row opens 「しまったもの」: search first, ［戻す］ without opening, a row opens it and it comes back', async ({ page }) => {
  await page.goto('/tests/chat-header-ui.html?list=open&history=many&archive=1')
  const list = page.getByRole('complementary', { name: 'AIへの相談' })
  const open = list.locator('[data-archived-open]')
  // Asked a moment after the list shows (the archive is never read on the startup path).
  await expect(open).toHaveText('しまったもの（3件）', { timeout: 10_000 })
  await open.click()
  const view = list.locator('[data-archived-view]')
  const box = view.getByRole('textbox', { name: 'しまった相談を検索' })
  await expect(box).toBeFocused()
  await expect(view.locator('[data-archived-row]')).toHaveCount(3)
  await expect(view.locator('[data-previous-version]')).toContainText('古い見積（前の版）')
  if (process.env.SCREENSHOTS) await list.screenshot({ path: `${process.env.SCREENSHOTS}/archived-view.png` })

  // Typed: the archive's own search.
  await box.fill('見積')
  await expect(view.locator('[data-archived-row]')).toHaveCount(1)
  await expect(view.locator('[data-archived-row="arch-1"]')).toContainText('先月の見積の相談')
  // ［戻す］: back to the list, not opened (no tab).
  await view.getByRole('button', { name: '「先月の見積の相談」を一覧に戻す' }).click()
  await expect.poll(async () => (await archive(page)).restored).toEqual(['arch-1'])
  await expect(view.locator('[data-archived-row]')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByRole('tab', { name: /先月の見積の相談/ })).toHaveCount(0)

  // A row opens the consultation (opening brings it back) and the list says it is held.
  await box.fill('')
  await view.locator('[data-archived-row="arch-3"] button').first().click()
  await expect.poll(async () => (await archive(page)).restored).toEqual(['arch-1', 'arch-3'])
  await expect.poll(async () => (await archive(page)).held.at(-1)).toContain('arch-3')
  // Back to the list: one left.
  await view.getByRole('button', { name: '相談の一覧に戻る' }).click()
  await expect(open).toHaveText('しまったもの（1件）', { timeout: 10_000 })
})

test('「（前の版）」 comes back as a consultation of its own and opens', async ({ page }) => {
  await page.goto('/tests/chat-header-ui.html?list=open&history=many&archive=1')
  const list = page.getByRole('complementary', { name: 'AIへの相談' })
  await list.locator('[data-archived-open]').click({ timeout: 10_000 })
  await list.locator('[data-previous-version]').click()
  await expect.poll(async () => (await archive(page)).previous).toEqual(['arch-9-1700000000000'])
  await expect.poll(async () => (await archive(page)).held.at(-1)).toContain('prev-copy')
})

test('the first sweep is said once in one line; closed, it stays closed after a reload', async ({ page }) => {
  await page.goto('/tests/chat-header-ui.html?list=open&history=many&archive=1')
  const list = page.getByRole('complementary', { name: 'AIへの相談' })
  const notice = list.locator('[data-sweep-notice]')
  await expect(notice).toHaveText('終わった相談 3 件をしまいました（検索で出ます）', { timeout: 10_000 })
  await notice.getByRole('button', { name: 'このお知らせを閉じる' }).click()
  await expect(notice).toHaveCount(0)
  await page.goto('/tests/chat-header-ui.html?list=open&history=many&archive=1&storage=keep')
  await expect(list.locator('[data-archived-open]')).toHaveText('しまったもの（3件）', { timeout: 10_000 })
  await expect(notice).toHaveCount(0)
})
