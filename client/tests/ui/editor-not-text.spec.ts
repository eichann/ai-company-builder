// A file that is not text in the editor (tests/editor-tabs-ui.tsx?view=not-text): nothing of it is shown as letters, and
// nothing is ever saved over it. What is text is main's answer (tests/ipc-fs.test.ts); the decisions, editor-disk-state.test.ts.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const ROOT = '/Users/demo/会社'
const SHEET = `${ROOT}/営業部/売上.xlsx`
const LIST = `${ROOT}/営業部/顧客リスト.csv`
const editor = (page: Page) => page.locator('.cm-content[role="textbox"]')
const tab = (page: Page, path: string) => page.getByTitle(path, { exact: true })
const pane = (page: Page) => page.getByTestId('not-text')
const writes = (page: Page) => page.evaluate(() => (window as unknown as { __acbWrites: unknown[] }).__acbWrites)
const setNotText = (page: Page, path: string, yes: boolean) =>
  page.evaluate(([p, y]) => (window as unknown as { __acbSetNotText: (p: string, y: boolean) => void }).__acbSetNotText(p as string, y as boolean), [path, yes])

test('an Excel file says it cannot be shown here and where it is, with nothing to type in', async ({ page }) => {
  const state = await openPreview(page, 'editor-tabs', { view: 'not-text' })
  await tab(page, SHEET).click()
  await expect(pane(page)).toContainText('ふだん使っているアプリで開いてください')
  await expect(pane(page)).toContainText('営業部/売上.xlsx')
  await expect(editor(page)).toHaveCount(0)
  await page.keyboard.press('a')
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForTimeout(1300)
  expect(await writes(page)).toEqual([])
  expectNoPageErrors(state)
})

test('an open file that is no longer text closes to typing, and opens again once it is text', async ({ page }) => {
  const state = await openPreview(page, 'editor-tabs', { view: 'not-text' })
  await tab(page, LIST).click()
  await expect(editor(page)).toContainText('A社,山田')
  await setNotText(page, LIST, true)
  await expect(pane(page)).toBeVisible()
  await setNotText(page, LIST, false)
  await expect(editor(page)).toContainText('A社,山田')
  expect(await writes(page)).toEqual([])
  expectNoPageErrors(state)
})

test('edits stay in the tab when the file stops being text: neither autosave, ⌘S nor closing saves over it', async ({ page }) => {
  const state = await openPreview(page, 'editor-tabs', { view: 'not-text' })
  await tab(page, LIST).click()
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText('\nB社,佐藤')
  await setNotText(page, LIST, true)
  await expect(page.getByRole('alert')).toContainText('保存を止めています')
  await expect(editor(page)).toContainText('B社,佐藤')
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForTimeout(1300)
  await page.locator('div.group', { has: tab(page, LIST) }).getByRole('button').click()
  await expect(page.getByRole('alertdialog')).toContainText('保存せずに閉じますか')
  await page.getByRole('button', { name: 'キャンセル' }).click()
  await expect(editor(page)).toContainText('B社,佐藤')
  expect(await writes(page)).toEqual([])
  expectNoPageErrors(state)
})
