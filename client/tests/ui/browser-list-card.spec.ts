// The card of the rest of a list (tests/browser-list-card-ui.html). Guards owner decision 2026-12-24 (案2): a row unlike
// the others does not go until it is chosen, a value is put right in the table itself, one press sends exactly what is
// shown, and a stop says in words which row it is and how far the list went.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const q = (o: Record<string, string> = {}) => (process.env.THEME ? { ...o, theme: process.env.THEME } : o)
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)
/** The member looks through the table to its end. */
const lookThrough = async (page: Page) => {
  await page.locator('[data-list-table]').evaluate(el => { el.scrollTop = el.scrollHeight; el.scrollLeft = el.scrollWidth })
  await expect(page.locator('[data-more-below], [data-more-right]')).toHaveCount(0)
}
const row = (page: Page, n: number) => page.locator(`[data-list-row="${n - 1}"]`)

test('the rows unlike the others come first with why, and stay out until chosen; one press sends the rest', async ({ page }) => {
  const state = await openPreview(page, 'browser-list-card', q())
  await expect(page.locator('[data-odd-row]')).toHaveCount(3)
  await expect(page.locator('[data-odd-row="16"]')).toContainText('年間見込みが空です')
  await expect(page.locator('[data-odd-row="41"]')).toContainText('9行目と、会社名が同じです')
  await expect(row(page, 17)).toContainText('入れません')
  await expect(page.locator('[data-key-value]').first()).toHaveText('入れる件数45件')
  await page.locator('[data-odd-row="16"]').getByRole('button', { name: 'この行も入れる' }).click()
  await expect(row(page, 17)).toContainText('入れます')
  await lookThrough(page)
  await page.getByRole('button', { name: '46件を登録する' }).click()
  await expect.poll(() => calls(page)).toEqual(['press {"cells":{},"go":{"16":true}}'])
  expectNoPageErrors(state)
})

test('an empty cell is chosen from the column\'s own words, and the row then goes', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q())
  await page.getByLabel('支払条件を選ぶ').selectOption('翌々月末')
  await expect(page.locator('[data-odd-row]')).toHaveCount(2)
  await expect(row(page, 31)).toContainText('翌々月末')
  await expect(row(page, 31)).toContainText('直しました')
  await expect(page.getByRole('button', { name: '46件を登録する' })).toBeVisible()
})

test('a value is put right in the table itself: the row and the total follow, and a sent row cannot be changed', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q())
  await row(page, 17).getByRole('button', { name: '17行目の年間見込みを直す' }).click()
  const field = row(page, 17).getByRole('textbox', { name: '年間見込み' })
  await field.fill('480,000円')
  await field.press('Enter')
  await expect(page.locator('[data-odd-row="16"]')).toHaveCount(0)
  await expect(row(page, 17)).toContainText('入れます')
  await expect(page.getByRole('button', { name: '46件を登録する' })).toBeVisible()
  await expect(row(page, 1)).toContainText('入りました')
  await expect(row(page, 1).getByRole('button')).toHaveCount(0)
})

test('a first row whose result only the member could say is named before the press, with nothing more to press', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ seen: '1' }))
  await expect(page.getByRole('note').first()).toContainText('1行目　あおば製作所は、結果が画面から分からず、あなたがサイトで見て')
  await lookThrough(page)
  await page.getByRole('button', { name: '45件を登録する' }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: '45件を登録する' }).click()
  await expect.poll(async () => (await calls(page)).length).toBe(1)
  await openPreview(page, 'browser-list-card', q())
  await expect(page.getByText('あなたがサイトで見て')).toHaveCount(0)
})

test('a table that goes on below its box fades there, until its end is seen', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q())
  await expect(page.locator('[data-more-below]')).toBeVisible()
  await row(page, 50).scrollIntoViewIfNeeded()
  await page.locator('[data-list-table]').evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(page.locator('[data-more-below]')).toHaveCount(0)
})

test('nothing goes before the table was seen to its last row and column: the press brings the next part', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 900 })
  await openPreview(page, 'browser-list-card', q())
  const press = page.getByRole('button', { name: '45件を登録する' })
  await expect(page.locator('[data-more-right]')).toBeVisible()
  await press.scrollIntoViewIfNeeded()
  await expect(press).not.toHaveAttribute('aria-disabled', 'true')
  await press.click()
  await expect(page.getByText('まだ送っていません。表の続きを出しました')).toBeVisible()
  const at = () => page.locator('[data-list-table]').evaluate(el => [el.scrollTop > 0, el.scrollLeft > 0])
  expect(await at()).toEqual([true, false])
  // The last row seen, the last column not.
  await page.locator('[data-list-table]').evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(page.locator('[data-more-below]')).toHaveCount(0)
  await press.scrollIntoViewIfNeeded()
  await expect(press).not.toHaveAttribute('aria-disabled', 'true')
  await press.click()
  await expect.poll(at).toEqual([true, true])
  expect(await calls(page)).toEqual([])
  await lookThrough(page)
  await press.click()
  await expect.poll(async () => (await calls(page)).length).toBe(1)
})

test('right first, then down: the end is seen all the same, in a table twice as wide as its box', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 })
  await openPreview(page, 'browser-list-card', q({ table: 'payments' }))
  const box = page.locator('[data-list-table]')
  await box.evaluate(el => { for (const td of el.querySelectorAll<HTMLElement>('td')) td.style.minWidth = `${el.clientWidth}px` })
  expect(await box.evaluate(el => el.scrollWidth / el.clientWidth)).toBeGreaterThan(2)
  await box.evaluate(el => { el.scrollLeft = el.scrollWidth })
  await expect(page.locator('[data-more-right]')).toHaveCount(0)
  await box.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(page.locator('[data-more-below]')).toHaveCount(0)
  await page.getByRole('button', { name: '8件を依頼する' }).click()
  await expect.poll(async () => (await calls(page)).length).toBe(1)
})

test('of a person\'s own sends: how many and what they add up to, large; the rows out of the ordinary apart, each to be left out', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ table: 'payments' }))
  const large = page.locator('[data-key-value]')
  await expect(large).toHaveText(['入れる件数8件', '金額の合計356,500円'])
  await expect(page.locator('[data-odd-row]')).toHaveCount(2)
  await expect(page.locator('[data-odd-row="8"]')).toContainText('金額の桁が、ほかの行と大きく違います')
  await expect(page.locator('[data-odd-row="10"]')).toContainText('あなたの頼みの中に')
  await expect(row(page, 9)).toContainText('あとで1件ずつ')
  await page.locator('[data-odd-row="8"]').getByRole('button', { name: '入れない' }).click()
  await expect(row(page, 9)).toContainText('入れません')
  await row(page, 3).getByRole('button', { name: '3行目：入れない' }).click()
  await expect(large.first()).toHaveText('入れる件数7件')
})

test('rows an earlier list sent are one line, not a warning each, and one press takes them back in', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'before' }))
  await expect(page.locator('[data-sent-before]')).toContainText('前の一覧で送った行が 48 件あります')
  await expect(page.locator('[data-odd-row]')).toHaveCount(0)
  await page.getByRole('button', { name: '前に送った行も入れる' }).click()
  expect(await calls(page)).toEqual(['take before'])
})

test('another subject goes through the same card', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ table: 'training' }))
  await expect(page.locator('[data-odd-row]')).toHaveCount(1)
  await expect(page.locator('[data-odd-row="9"]')).toContainText('2行目と、社員番号が同じです')
  await expect(page.getByRole('button', { name: '21件を予約する' })).toBeVisible()
})

test('a row nobody can say about: which, how far, and two answers; its row is in view', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'unknown' }))
  await expect(page.getByText('23行目　さくら印刷が入ったか分かりません')).toBeVisible()
  await expect(page.getByText(/^まだ \d+ 件・入りました \d+ 件・断られました（入っていません） 1 件・入ったか分かりません 1 件$/)).toBeVisible()
  await expect(row(page, 23)).toBeInViewport()
  await expect(row(page, 23)).toContainText('入ったか分かりません')
  await page.getByRole('button', { name: '入っていなかった' }).click()
  expect(await calls(page)).toEqual(['answer 22 false'])
})

test('finished: what is not in is listed with why, put right in the table, and asked for again', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'finished' }))
  await expect(page.getByText('50 行のうち 45 件が入りました・1 件は送りました（入ったかは未確認）')).toBeVisible()
  await expect(page.getByText('入っていない行が 4 件あります')).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: '同じ名前の取引先があります' })).toContainText('13行目')
  await expect(row(page, 13).getByRole('button', { name: '13行目の会社名を直す' })).toBeAttached()
  await expect(row(page, 14).getByRole('button')).toHaveCount(0)
  await page.getByRole('button', { name: '入っていない行をもう一度確かめる' }).click()
  expect(await calls(page)).toEqual(['go on'])
})

test('a first row: what goes where, which column it came from, and its own press; then the table, with one press for exactly what it shows', async ({ page }) => {
  const state = await openPreview(page, 'browser-list-card', q({ at: 'live' }))
  const first = page.locator('[data-first-row="0"]')
  await expect(page.getByText('1件目を入れます（50 件のうち）')).toBeVisible()
  await expect(first.getByRole('row').filter({ hasText: '会社名' })).toContainText('あおば製作所')
  await expect(first.getByRole('row').filter({ hasText: 'status' })).toContainText('（表にない値）')
  // Nothing was sent before the press, and nothing says so.
  await expect(row(page, 1)).toContainText('まだ')
  await expect(page.locator('[data-list-table]').getByText('入れています')).toHaveCount(0)
  await page.getByText('くわしく').click()
  await expect(page.getByText('「メモ」の列は、サイトに入れません')).toBeVisible()
  await expect(page.locator('[data-respelled]')).toHaveText('年間見込み（1,200 → 1200）は、サイトの書き方で入れます。')
  await expect(page.locator('[data-list-file]')).toHaveText('元の表：取引先/一覧.csv（AI がこの相談で作りました）')
  await page.getByRole('button', { name: 'この1件を入れる' }).click()
  await expect(page.locator('[data-beside]')).toHaveText('どの行にも、次も入ります：status「open」・title（「会社名」と同じ値）')
  await expect(page.getByRole('button', { name: '45件を入れる' })).toBeVisible()
  await page.locator('[data-odd-row="16"]').getByRole('button', { name: 'この行も入れる' }).click()
  await lookThrough(page)
  // The press counts only once its button was in sight.
  await page.getByRole('button', { name: '46件を入れる' }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: '46件を入れる' }).click()
  await expect(page.locator('[data-list-phase="running"]')).toBeVisible()
  const edits = { cells: {}, go: { 16: true } }
  expect((await calls(page)).map(c => JSON.parse(c) as unknown)).toEqual([{ do: 'first', row: 0, pressed: true }, { do: 'edit', edits }, { do: 'press', edits }])
  expectNoPageErrors(state)
})

test('signed out: one press opens the site, and coming back goes on by itself', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'live-login' }))
  await page.getByRole('button', { name: '開いてログインする' }).click()
  await expect.poll(() => calls(page)).toEqual(['{"do":"open-site"}'])
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await expect(page.locator('[data-list-phase="running"]')).toBeVisible()
  expect(await calls(page)).toEqual(['{"do":"open-site"}', '{"do":"go-on"}'])
})

test('stopped while a row is out: when nobody knows whether it went in, the card asks by itself', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'live-pausing' }))
  await page.locator('[data-list-phase="running"]').getByRole('button', { name: '' }).first().click()
  await expect(page.getByRole('button', { name: '入っていなかった' })).toBeVisible({ timeout: 6000 })
})
