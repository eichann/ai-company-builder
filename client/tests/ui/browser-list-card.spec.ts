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
  await expect(row(page, 17)).toContainText('登録しません')
  await expect(page.locator('[data-key-value]').first()).toHaveText('登録する件数45件')
  await page.locator('[data-odd-row="16"]').getByRole('button', { name: 'この行も登録する' }).click()
  await expect(row(page, 17)).toContainText('登録します')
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
  await expect(row(page, 17)).toContainText('登録します')
  await expect(page.getByRole('button', { name: '46件を登録する' })).toBeVisible()
  await expect(row(page, 1)).toContainText('登録しました')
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
  await expect(page.getByText('まだ送っていません。表を下まで')).toBeVisible()
  const at = () => page.locator('[data-list-table]').evaluate(el => [el.scrollTop > 0, el.scrollLeft > 0])
  // To the right end first, the row's name staying in sight.
  expect(await at()).toEqual([false, true])
  await expect(row(page, 1).getByText('あおば製作所')).toBeInViewport()
  await page.locator('[data-list-table]').evaluate(el => { el.scrollLeft = el.scrollWidth })
  await expect(page.locator('[data-more-right]')).toHaveCount(0)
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
  await expect(large).toHaveText(['依頼する件数8件', '金額の合計356,500円'])
  await expect(page.locator('[data-odd-row]')).toHaveCount(2)
  await expect(page.locator('[data-odd-row="8"]')).toContainText('金額の桁が、ほかの行と大きく違います')
  await expect(page.locator('[data-odd-row="10"]')).toContainText('あなたの頼みの中に')
  await expect(row(page, 9)).toContainText('あとで1件ずつ')
  await page.locator('[data-odd-row="8"]').getByRole('button', { name: '依頼しない' }).click()
  await expect(row(page, 9)).toContainText('依頼しません')
  await row(page, 3).getByRole('button', { name: '3行目：依頼しない' }).click()
  await expect(large.first()).toHaveText('依頼する件数7件')
  // Every row is counted in the one line at the top.
  await expect(page.getByText('7件をまとめて依頼します（1件は、あとで1件ずつ・2件は依頼しません）')).toBeVisible()
})

test('rows an earlier list sent are one line, not a warning each, and one press takes them back in', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'before' }))
  await expect(page.locator('[data-sent-before]')).toContainText('前の一覧で送った行が 48 件あります')
  await expect(page.locator('[data-odd-row]')).toHaveCount(0)
  await page.getByRole('button', { name: '前に送った行も登録する' }).click()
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
  await expect(page.getByText(/^50件中\d+件登録して、止まりました。23行目\sさくら印刷が入ったか分かりません$/)).toBeVisible()
  await expect(page.getByText(/^登録しました \d+ 件・入ったか分かりません 1 件・断られました（入っていません） 1 件・.*まだ \d+ 件$/)).toBeVisible()
  await expect(row(page, 23)).toBeInViewport()
  await expect(row(page, 23)).toContainText('入ったか分かりません')
  await page.getByRole('button', { name: '入っていなかった' }).click()
  expect(await calls(page)).toEqual(['answer 22 false'])
})

test('finished: what is not in is listed with why, put right in the table, and asked for again', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'finished' }))
  await expect(page.locator('[data-key-value]')).toHaveText('50件のうち45件を登録しました')
  await expect(page.getByText('1 件は送りました（入ったかは未確認）。')).toBeVisible()
  await expect(page.getByText('入っていない行が 4 件あります')).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: '同じ名前の取引先があります' })).toContainText('13行目')
  await expect(row(page, 13).getByRole('button', { name: '13行目の会社名を直す' })).toBeAttached()
  // The rows that are in are one press away.
  await expect(row(page, 14)).toHaveCount(0)
  await page.getByRole('button', { name: '50件の表を見る' }).click()
  await expect(row(page, 14).getByRole('button')).toHaveCount(0)
  await page.getByRole('button', { name: '入っていない行をもう一度確かめる' }).click()
  expect(await calls(page)).toEqual(['go on'])
})

test('the table\'s words taken for a choice of the site\'s: every pair in sight on the first row\'s card and before the one press, with nothing opened', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'live', chosen: '1' }))
  const said = page.locator('[data-chosen-pair]')
  await expect(said).toHaveText(['種類：仕入 → 仕入先', '種類：外注 → 外注先'])
  for (const n of [0, 1]) await expect(said.nth(n)).toBeVisible()
  await page.getByRole('button', { name: 'この1件を入れる' }).click()
  await expect(page.getByRole('button', { name: '45件を入れる' })).toBeVisible()
  await expect(said).toHaveText(['種類：仕入 → 仕入先', '種類：外注 → 外注先'])
  for (const n of [0, 1]) await expect(said.nth(n)).toBeVisible()
})

test('more pairs than the window holds: the one press sends nothing until every one of them was on screen', async ({ page }) => {
  await page.setViewportSize({ width: 860, height: 420 })
  await openPreview(page, 'browser-list-card', q({ at: 'live', chosen: 'many' }))
  const one = page.getByRole('button', { name: 'この1件を入れる' })
  await one.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1_000)
  await one.click()
  const press = page.getByRole('button', { name: /^\d+件を入れる$/ })
  await expect(press).toBeAttached()
  const before = (await calls(page)).length
  await page.locator('[data-list-table]').evaluate(el => el.scrollIntoView({ block: 'end' }))
  await lookThrough(page)
  await press.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1_000)
  await press.click()
  await expect(page.getByText('サイトの候補に合わせた言葉を、最後まで見てから')).toBeAttached()
  expect(await calls(page)).toHaveLength(before)
  for (let i = 0; i < 40; i += 1) {
    await page.locator('[data-chosen-pair]').nth(i).scrollIntoViewIfNeeded()
    await page.waitForTimeout(30)
  }
  await press.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1_000)
  await press.click()
  await expect.poll(async () => (await calls(page)).length).toBe(before + 1)
})

test('seen on the site\'s own list after they went: how many and by what, and what it does not show is one press away', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'finished', page: '1' }))
  await expect(page.getByText(/^\d+件は、サイトの画面で確かめました（会社名・種類）。1 件は送りました（入ったかは未確認）。$/)).toBeVisible()
  await expect(page.getByText('「支払条件」「年間見込み」は、送った値と同じ形では画面に出ていないので、確かめていません。')).toBeHidden()
  await page.getByText('くわしく').first().click()
  await expect(page.getByText('「支払条件」「年間見込み」は、送った値と同じ形では画面に出ていないので、確かめていません。')).toBeVisible()
})

test('a row not told apart from its like there: which one, and what to look for', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'finished', alike: '1' }))
  await expect(page.getByText(/1 件は送りました（入ったかは未確認）。21行目\sあおば印刷は、同じ中身の行が前からサイトにもあり、見分けられませんでした。サイトで1つ増えていれば、入っています。/)).toBeVisible()
})

test('while that is looked at: one line says so, nothing is said to be unknown yet, and it can be stopped', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'finished', checking: '1' }))
  await expect(page.getByText('送った行が入ったかを、サイトの画面で確かめています。')).toBeVisible()
  await expect(page.getByText(/未確認）。/)).toHaveCount(0)
  await page.getByRole('button', { name: 'ここで止める' }).click()
  expect(await calls(page)).toEqual(['pause'])
})

test('a first row: what goes where, which column it came from, and its own press; then the table, with one press for exactly what it shows', async ({ page }) => {
  const state = await openPreview(page, 'browser-list-card', q({ at: 'live' }))
  await expect(page.getByText('1件目を入れます（50 件のうち）')).toBeVisible()
  await expect(page.locator('[data-first-place="会社名"]')).toContainText('あおば製作所')
  await expect(page.locator('[data-first-place="status"]')).toContainText('表にない値')
  // Nothing was sent before the press, and nothing says so.
  await expect(row(page, 1)).toHaveCount(0)
  await page.getByRole('button', { name: '50件の表を見る' }).click()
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
  await page.getByRole('button', { name: /^\d+件を入れる$/ }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: /^\d+件を入れる$/ }).click()
  await expect(page.locator('[data-list-phase="running"]')).toBeVisible()
  const edits = { cells: {}, go: { 16: true } }
  expect((await calls(page)).map(c => JSON.parse(c) as unknown)).toEqual([{ do: 'first', row: 0, pressed: true }, { do: 'edit', edits }, { do: 'press', edits }])
  expectNoPageErrors(state)
})

test('signed out with rows in, and nothing tells the account: coming back sends nothing, and the one main button then goes on', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'live-login' }))
  await expect(page.getByText(/違うアカウントだと、残りはそちらに入ります/)).toBeVisible()
  await page.getByRole('button', { name: '開いてログインする' }).click()
  await expect.poll(() => calls(page)).toEqual(['{"do":"open-site"}'])
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await expect(page.locator('[data-list-phase="stopped"]')).toBeVisible()
  expect(await calls(page)).toEqual(['{"do":"open-site"}'])
  await page.getByRole('button', { name: '同じアカウントで続ける' }).click()
  await expect(page.locator('[data-list-phase="running"]')).toBeVisible()
  expect(await calls(page)).toEqual(['{"do":"open-site"}', '{"do":"go-on","sameAccount":true}'])
})

test('signed out, and the app can tell the account: one press opens the site, and coming back goes on by itself', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'live-login-marked' }))
  await page.getByRole('button', { name: '開いてログインする' }).click()
  await expect.poll(() => calls(page)).toEqual(['{"do":"open-site"}'])
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await expect(page.locator('[data-list-phase="running"]')).toBeVisible()
  expect(await calls(page)).toEqual(['{"do":"open-site"}', '{"do":"go-on"}'])
})

test('another account than the list\'s: why it stands still, and the site one press away', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'other-account' }))
  await expect(page.getByText(/違うアカウントでログインしています/)).toBeVisible()
  await page.getByRole('button', { name: 'サイトを開く' }).click()
  expect(await calls(page)).toEqual(['open'])
})

test('the account could not be read: the words send the member to the site, and it is one press away beside the one main button', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'account-unread' }))
  await expect(page.getByText(/読み取れませんでした（違うアカウントとは限りません）/)).toBeVisible()
  await page.getByRole('button', { name: 'サイトを開く' }).click()
  expect(await calls(page)).toEqual(['open'])
  await expect(page.locator('button.bg-primary')).toHaveCount(1)
})

test('a list that stopped for a reason the site says nothing of offers no way there', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'refusals' }))
  await expect(page.getByText(/サイトに続けて断られました/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'サイトを開く' })).toHaveCount(0)
})

test('stopped while a row is out: when nobody knows whether it went in, the card asks by itself', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ at: 'live-pausing' }))
  await page.locator('[data-list-phase="running"]').getByRole('button', { name: '' }).first().click()
  await expect(page.getByRole('button', { name: '入っていなかった' })).toBeVisible({ timeout: 6000 })
})

test.describe('in a window of 860 by 700, the press is in sight from the start', () => {
  test.use({ viewport: { width: 860, height: 700 } })
  for (const [name, o, press] of [
    ['the first row of a wide list', { table: 'loans', at: 'first' }, 'この1件を申請する'],
    ['the first row of payments', { table: 'payments', at: 'first' }, 'この1件を依頼する'],
    ['the rest of a wide list', { table: 'loans' }, '47件を申請する'],
    ['the rest of payments', { table: 'payments' }, '8件を依頼する'],
    ['the rest with eleven rows apart', { table: 'loans', many: '1' }, '37件を申請する'],
  ] as const) {
    test(name, async ({ page }) => {
      await openPreview(page, 'browser-list-card', q(o))
      await expect(page.getByRole('button', { name: press })).toBeInViewport({ ratio: 1 })
      if (!('at' in o)) await expect(page.locator('[data-key-value]').first()).toBeInViewport({ ratio: 1 })
    })
  }
})

test('one of the first rows: only that row, the source column named where it is called otherwise, the table one press away', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ table: 'loans', at: 'first' }))
  await expect(page.locator('[data-first-place]')).toHaveCount(5)
  await expect(page.locator('[data-first-place="利用開始日"]')).toContainText('元の列：貸出日')
  await expect(page.locator('[data-first-place="機種"]')).not.toContainText('元の列')
  await expect(page.locator('[data-list-table]')).toHaveCount(0)
  await expect(page.getByText(/まだ \d+ 件/)).toHaveCount(0)
  await page.getByRole('button', { name: '50件の表を見る' }).click()
  await expect(page.locator('[data-list-row]')).toHaveCount(50)
  await page.getByRole('button', { name: '表をたたむ' }).click()
  await expect(page.locator('[data-list-table]')).toHaveCount(0)
})

test('values the member did not give are said on the first rows\' own card too', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ table: 'loans', at: 'first', foreign: 'all' }))
  await expect(page.getByText('表を開いて中身を確かめてから、新しい相談で付けると、まとめて押せます')).toHaveCount(1)
})

test('many rows apart: two are open, the others one press away; when none is theirs, one sentence instead of a list', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ table: 'loans', many: '1' }))
  await expect(page.getByText('37件をまとめて申請します（11件は、あとで1件ずつ）')).toBeVisible()
  await expect(page.locator('[data-odd-row]')).toHaveCount(2)
  await page.getByRole('button', { name: 'ほか 9 件も見る' }).click()
  await expect(page.locator('[data-odd-row]')).toHaveCount(11)
  await openPreview(page, 'browser-list-card', q({ table: 'loans', foreign: 'all' }))
  await expect(page.getByText('表を開いて中身を確かめてから、新しい相談で付けると、まとめて押せます')).toHaveCount(1)
  // What else is odd still stands with its row.
  await expect(page.locator('[data-odd-row]')).toHaveCount(1)
  await openPreview(page, 'browser-list-card', q({ table: 'payments', foreign: 'changed' }))
  await expect(page.locator('[data-odd-row="5"]')).toContainText('あなたが渡した表と違います（4,150円 → 41,500円）')
})

test('all in: how many, large and in the past, the table folded; a list a newer one took over names what it did not send', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ table: 'loans', at: 'finished' }))
  await expect(page.locator('[data-key-value]')).toHaveText('50件のうち50件を申請しました')
  await expect(page.locator('[data-beside]')).toContainText('どの行にも、次も入れました')
  await expect(page.locator('[data-list-table]')).toHaveCount(0)
  await openPreview(page, 'browser-list-card', q({ table: 'payments', at: 'finished', ended: '1' }))
  await expect(page.locator('[data-key-value]')).toHaveText('12件のうち2件を依頼しました')
  await expect(page.getByText('この一覧からは、もう送りません。新しい一覧に無い行は、相談で頼み直してください。')).toBeVisible()
  await expect(page.getByText('入っていない行が 10 件あります')).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: '仮デザイン' })).toHaveCount(1)
})

test('in a low window the table\'s end still comes into view', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 340 })
  await openPreview(page, 'browser-list-card', q({ table: 'payments' }))
  const press = page.getByRole('button', { name: '8件を依頼する' })
  for (let i = 0; i < 12 && (await calls(page)).length === 0; i++) {
    await press.scrollIntoViewIfNeeded()
    await expect(press).not.toHaveAttribute('aria-disabled', 'true')
    await press.click()
    await page.waitForTimeout(150)
  }
  expect(await calls(page)).toHaveLength(1)
})

test('a table an AI made and the member gave: said on the first rows\' card and beside the one press, with the table one press away', async ({ page }) => {
  for (const at of ['first', 'rest']) {
    await openPreview(page, 'browser-list-card', q({ table: 'payments', at, foreign: 'by-ai' }))
    await expect(page.getByText('AI が作った表です。中身を確かめてから押してください。')).toBeInViewport()
    await expect(page.getByRole('button', { name: '経理/1月の支払い.csv' })).toBeVisible()
  }
  await expect(page.getByRole('button', { name: '9件を依頼する' })).toBeVisible()
  await openPreview(page, 'browser-list-card', q({ table: 'payments' }))
  await expect(page.getByText('AI が作った表です')).toHaveCount(0)
})

test('a table the member gave, made by nobody knows whom: one quiet line beside the table, no word of an AI', async ({ page }) => {
  for (const at of ['first', 'rest']) {
    await openPreview(page, 'browser-list-card', q({ table: 'payments', at, foreign: 'none' }))
    await expect(page.getByText('この表の値で送ります。中身を確かめてから押してください。')).toBeVisible()
    await expect(page.getByText('AI が作った')).toHaveCount(0)
  }
})

test('rows the site has already stay out, each with the site\'s own line and how far it was seen; one the member chose goes on its own card', async ({ page }) => {
  const state = await openPreview(page, 'browser-list-card', q({ there: '1' }))
  const there = page.locator('[data-there="2"]')
  await expect(there).toContainText('サイトにもうある行が 2 件あります')
  await expect(there).toContainText(/12\/27 \d{2}:\d{2}に、サイトの一覧を最後まで見ました（2画面・60件中60件まで）/)
  await expect(page.locator('[data-there-row="3"]')).toContainText('サイトの文：104 | ひかり製作所')
  await expect(row(page, 4)).toContainText('登録しません')
  await expect(page.locator('[data-key-value]').first()).toHaveText('登録する件数43件')
  await page.locator('[data-there-row="3"]').getByRole('button', { name: 'この行は入れてよい' }).click()
  await expect(page.locator('[data-there="1"]')).toBeVisible()
  await expect(page.locator('[data-odd-row="3"]')).toContainText('あなたが入れると選びました')
  await expect(row(page, 4)).toContainText('あとで1件ずつ')
  await expect(page.locator('[data-key-value]').first()).toHaveText('登録する件数43件')
  // Both decided on: how far it was seen stays said, and never that none was there.
  await page.locator('[data-there-row="5"]').getByRole('button', { name: 'この行は入れてよい' }).click()
  await expect(page.locator('[data-there="0"]')).toContainText('最後まで見ました')
  await expect(page.getByText('同じ行はありませんでした')).toHaveCount(0)
  await openPreview(page, 'browser-list-card', q({ there: 'in' }))
  await expect(page.locator('[data-there="0"]')).toContainText('最後まで見ました')
  await expect(page.getByText('同じ行はありませんでした')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a row put right was looked for by its values from before: said with how far it was seen', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ there: '1', changed: '1' }))
  await expect(page.locator('[data-there-changed]')).toHaveText('値を直した行が 1 件あります。サイトとは、直す前の値で見比べました。')
  await openPreview(page, 'browser-list-card', q({ there: '1' }))
  await expect(page.locator('[data-there="2"]')).toBeVisible()
  await expect(page.locator('[data-there-changed]')).toHaveCount(0)
})

test('all but a few there: the first two in sight, the others one press away', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ there: 'many' }))
  await expect(page.locator('[data-there-row]')).toHaveCount(2)
  await page.locator('[data-there]').getByRole('button', { name: /^ほか \d+ 件も見る$/ }).click()
  await expect(page.locator('[data-there-row]')).toHaveCount(48)
})

test('not seen to the end, or not at all: said before the press, and the press is there', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ look: 'part' }))
  await expect(page.locator('[data-there="0"]')).toContainText('見た所に、同じ行はありませんでした。')
  await expect(page.locator('[data-there="0"]')).toContainText('まだ見ていない所があるかもしれません（2画面・60件中40件まで）')
  await openPreview(page, 'browser-list-card', q({ look: 'not-seen' }))
  await expect(page.getByText('サイトにもう入っているかは、見られませんでした。前に入れた表なら、二重になるかもしれません。')).toBeVisible()
  await expect(page.getByRole('button', { name: '45件を登録する' })).toBeEnabled()
})

test('while the site is looked at: one line says so, values can be put right, and nothing is there to press for', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ look: 'looking' }))
  await expect(page.getByText('サイトにもう入っている行が無いか、見ています。')).toBeVisible()
  await page.getByRole('button', { name: 'ここで止める' }).click()
  expect(await calls(page)).toEqual(['pause'])
  await expect(row(page, 1).getByRole('button', { name: '1行目の会社名を直す' })).toBeVisible()
  await expect(page.getByRole('button', { name: /件を登録する$/ })).toHaveCount(0)
  await expect(page.locator('[data-odd-row]')).toHaveCount(0)
})

test('looked at anew at a press on another day: the same line, the table in sight, the press away, and it can be stopped', async ({ page }) => {
  await openPreview(page, 'browser-list-card', q({ look: 'anew' }))
  await expect(page.getByText('サイトにもう入っている行が無いか、見ています。')).toBeVisible()
  await expect(page.locator('[data-list-row]')).toHaveCount(50)
  await expect(page.getByRole('button', { name: /件を登録する$/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'ここで止める' })).toBeEnabled()
})
