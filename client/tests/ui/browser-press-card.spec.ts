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
  // …and the characters typed into the site are there to look at.
  await expect(card.getByText('金額：12000')).toBeHidden()
  await expect(card.locator('[data-press-item][data-not-written="true"]')).toContainText('部長')
  // Not said to be writing while it waits for the person, and when the wait ends is said.
  await expect(page.getByText('書いています…')).toHaveCount(0)
  // Where it goes and what is done there, in words a member reads; the whole address is one press away.
  await expect(card.getByText('送り先', { exact: true })).toBeVisible()
  await expect(card.getByText('shop.example.test', { exact: true })).toBeVisible()
  await expect(card.getByText('送る（作る・保存する）', { exact: true })).toBeVisible()
  const address = card.getByText('shop.example.test/api/orders/register')
  await expect(address).toBeHidden()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(address).toBeVisible()
  await expect(card).not.toContainText('POST')
  await expect(card).toContainText('11:17 を過ぎると送らずに終わります。')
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

test('a send the plan did not name: said so, its whole address open, a plain ［送る］ and no claim of what it does', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', unplanned: '1' }))
  const card = page.locator('[data-press-card]')
  await expect(card).toContainText('計画になかった送信です')
  await expect(card.getByText('shop.example.test/api/orders/41/cancel')).toBeVisible()
  await expect(card).not.toContainText('作る・保存する', { useInnerText: true }) // what is in sight: ［くわしく］ tells the plan's own writes
  await expect(card.getByRole('button', { name: '申請する' })).toHaveCount(0)
  await card.getByRole('button', { name: '送る', exact: true }).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
  expectNoPageErrors(state)
})

test('a second card that reads the same as one already sent says so on top; a first one does not', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1' }))
  await expect(page.locator('[data-press-card]')).not.toContainText('すでに一度送っています')
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', again: '1' }))
  await expect(page.locator('[data-press-card]').getByRole('note')).toContainText('すでに一度送っています。もう一度押すと、2回送ります。')
  expectNoPageErrors(state)
})

test('a send made before: said with when and who on top, and the one button sends it again', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', sent: '1' }))
  const card = page.locator('[data-press-card]')
  await expect(card).toContainText('この件は、もう送っています')
  await expect(card.getByRole('note')).toContainText('佐藤さんが送りました。これまでに2回送っていて、押すと3回目です。サイトに届いていないことを確かめてから押してください。')
  await card.getByRole('button', { name: 'もう一度送る' }).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
  expectNoPageErrors(state)
})

test('［やめる］ says no for the registration it shows; nothing is pressed', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1' }))
  await page.locator('[data-press-card]').getByRole('button', { name: 'やめる' }).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 false'])
  expectNoPageErrors(state)
})

test('a file only the app holds is shown whole before the press: every page, a text\'s every line, and a source to be careful of on top', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', files: '1' }))
  const card = page.locator('[data-press-card]')
  await expect(card.locator('[data-sent-file] img')).toHaveCount(4)
  await expect(card).toContainText('全3ページ')
  // What could not be shown is marked in its place and warned of on top; the one button stays.
  await expect(card.getByText('2ページ目は表示できませんでした', { exact: true })).toHaveCount(1)
  await expect(card.getByRole('note')).toContainText('一部.pdfの2ページ目は中身を確かめられていません')
  await expect(card.getByRole('note')).toContainText('このファイルは中身を確かめられていません')
  // The press counts once the button has stood in sight (`useSettledPress`).
  await card.getByRole('button', { name: '申請する' }).scrollIntoViewIfNeeded()
  await expect(card.getByRole('button', { name: '申請する' })).toBeEnabled()
  await expect(card).toContainText('12/01,500')
  await expect(card).toContainText('別のサイトが出した物があります')
  const last = card.getByRole('img', { name: '受け取ったファイル.pdf 3ページ目' })
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport()
  expectNoPageErrors(state)
})

const press = (page: import('@playwright/test').Page) => page.locator('[data-press-card]').getByRole('button', { name: '申請する' })

test('a press right as the card comes sends nothing and says so; the same press a moment later sends once', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1' }))
  await press(page).click({ force: true })
  await expect(page.locator('[data-press-card]')).toContainText('まだ送っていません')
  expect(await calls(page)).toEqual([])
  await press(page).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
})

test('only the values the member did not write are marked, and they are named first', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', rows: 'file' }))
  const card = page.locator('[data-press-card]')
  await expect(card.locator('[data-not-written="true"]')).toHaveCount(1)
  await expect(card.locator('[data-not-written="true"]')).toContainText('level')
  await expect(card.locator('[data-press-look]')).toContainText('「level（画面で見た覚えのない項目）」')
  await expect(card).toContainText('見積書_みほん食品.pdf')
  // An empty field is shown, not coloured: it holds nothing to compare.
  await expect(card.locator('[data-press-empty]')).toContainText('備考')
  await expect(card.locator('[data-press-empty]')).not.toHaveAttribute('data-not-written', 'true')
  // Nothing of what is sent is folded; the AI's words about the work are, below it.
  await expect(card.locator('dl details, details [data-press-item], details [data-press-empty]')).toHaveCount(0)
  await expect(card.getByText('秋のクーポンを複製して、冬のクーポンを作ります')).toBeHidden()
})

test('many values: jumping past them to the button sends nothing and goes to the first one not seen; read through, one press sends', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 500 })
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', rows: '30' }))
  await press(page).evaluate(el => el.scrollIntoView({ block: 'end' }))
  await press(page).click()
  await expect(page.locator('[data-press-card]')).toContainText('まだ表示していない値がある')
  expect(await calls(page)).toEqual([])
  await expect(page.locator('[data-press-item]').last()).not.toBeInViewport()
  const rows = await page.locator('[data-row-piece]').count()
  for (let i = 0; i < rows; i++) { await page.locator('[data-row-piece]').nth(i).evaluate(el => new Promise(r => { el.scrollIntoView({ block: 'center' }); requestAnimationFrame(() => requestAnimationFrame(r)) })) }
  await press(page).scrollIntoViewIfNeeded()
  await press(page).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
})

test('a value cut off by the edge of the screen is not seen yet', async ({ page }) => {
  // So narrow that one piece of the text takes several lines, and the screen ends inside it.
  await page.setViewportSize({ width: 360, height: 600 })
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', rows: 'long' }))
  const piece = page.locator('[data-row-piece]').nth(8)
  await piece.waitFor()
  const seen = await piece.evaluate(async el => {
    // The whole list goes by, but this piece only ever by its first pixels: the rest is jumped over.
    let pane = el.parentElement!
    while (pane.parentElement && pane.scrollHeight <= pane.clientHeight + 1) pane = pane.parentElement
    const height = pane.clientHeight
    const top = el.getBoundingClientRect().top + pane.scrollTop
    const settle = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    for (let y = 0; y + height < top + 6; y += 100) { pane.scrollTop = y; await settle() }
    pane.scrollTop = top + 6 - height; await settle()
    for (let y = top + el.getBoundingClientRect().height - 6; y < pane.scrollHeight; y += 100) { pane.scrollTop = y; await settle() }
    return el.getClientRects().length
  })
  expect(seen).toBeGreaterThan(1)
  await press(page).evaluate(el => el.scrollIntoView({ block: 'end' }))
  await press(page).click()
  await expect(page.locator('[data-press-card]')).toContainText('まだ表示していない値がある')
  expect(await calls(page)).toEqual([])
})

test('a text longer than the screen: its beginning and its end seen is not the whole of it', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 500 })
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', rows: 'long' }))
  await page.locator('[data-press-item]').last().waitFor()
  await press(page).evaluate(el => el.scrollIntoView({ block: 'end' }))
  await press(page).click()
  await expect(page.locator('[data-press-card]')).toContainText('まだ表示していない値がある')
  await expect(page.locator('[data-press-item]').last()).toContainText('相談に書いていない値：1行目')
  expect(await calls(page)).toEqual([])
})

/** The window is made so low that the button's lower edge is cut off; then presses land on the part that shows. */
async function cutLowerEdge(page: import('@playwright/test').Page, button: import('@playwright/test').Locator) {
  const width = page.viewportSize()!.width
  const scrolled = await button.evaluate(el => { let top = 0; for (let p = el.parentElement; p; p = p.parentElement) top += p.scrollTop; return top })
  const box = (await button.boundingBox())!
  expect(scrolled).toBe(0)
  await page.setViewportSize({ width, height: Math.floor(box.y + box.height - 6) })
  await expect(button).not.toBeInViewport({ ratio: 1 })
  // Long enough that only the hidden edge can be the reason.
  await page.waitForTimeout(1600)
}
const clickShownPart = async (page: import('@playwright/test').Page, button: import('@playwright/test').Locator) => {
  const box = (await button.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + 5)
}

test('［任せる］ with its lower edge off the screen: the press entrusts nothing but brings the button whole; the next press goes', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1' }))
  const button = page.getByRole('button', { name: '任せる' })
  await button.waitFor()
  await cutLowerEdge(page, button)
  await clickShownPart(page, button)
  await expect(page.getByText('まだ進めていません')).toBeVisible()
  expect(await calls(page)).toEqual([])
  await expect(button).toBeInViewport({ ratio: 1 })
  await page.waitForTimeout(1600)
  await clickShownPart(page, button)
  await expect.poll(() => calls(page)).toEqual(['runBrowserWrite'])
})

test('the second click of a pair that began elsewhere entrusts nothing, and is answered', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1' }))
  const button = page.getByRole('button', { name: '任せる' })
  await button.waitFor()
  await page.waitForTimeout(1600)
  await button.dispatchEvent('click', { detail: 2 })
  await expect(page.getByText('まだ進めていません')).toBeVisible()
  expect(await calls(page)).toEqual([])
})

test('a given value left out and one in another field are said on top before the press, never among the quiet empty ones', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', rows: 'odd' }))
  const card = page.locator('[data-press-card]')
  await expect(card.getByRole('note')).toContainText('「備考」は、入るはずの値が入っていません（空のまま送ります）')
  await expect(card.getByRole('note')).toContainText('欄が違うかもしれない値があります')
  await expect(card.locator('[data-press-empty]')).toHaveCount(0)
  await expect(card.locator('[data-press-item]', { hasText: '備考' })).toBeVisible()
})

const entrust = (page: import('@playwright/test').Page) => page.getByRole('button', { name: '任せる' })

test('［任せる］ with every value on screen beside it: one press, as ever', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 900 })
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', own: '16' }))
  await entrust(page).evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect(page.locator('[data-own-values] [data-row-piece]').first()).toBeInViewport({ ratio: 1 })
  await expect(entrust(page)).not.toHaveAttribute('aria-disabled', 'true')
  await entrust(page).click()
  await expect.poll(async () => (await calls(page)).length).toBe(1)
})

test('［任せる］ with more values than the screen holds: a press goes to the first one not seen; read through, one press lets it go', async ({ page }) => {
  // The page opens on a screen that ends above the card's values; the button is then jumped to.
  await page.setViewportSize({ width: 760, height: 500 })
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', own: '40' }))
  await expect(page.locator('[data-own-values] [data-row-piece]')).toHaveCount(40)
  await entrust(page).evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect(entrust(page)).not.toHaveAttribute('aria-disabled', 'true')
  await entrust(page).click()
  await expect(entrust(page)).not.toBeInViewport()
  await expect(page.locator('[data-write-phase="ready"]')).toContainText('まだ表示していない値がある')
  expect(await calls(page)).toEqual([])
  const rows = await page.locator('[data-row-piece]').count()
  for (let i = 0; i < rows; i++) { await page.locator('[data-row-piece]').nth(i).evaluate(el => new Promise(r => { el.scrollIntoView({ block: 'center' }); requestAnimationFrame(() => requestAnimationFrame(r)) })) }
  await entrust(page).scrollIntoViewIfNeeded()
  await expect(entrust(page)).not.toHaveAttribute('aria-disabled', 'true')
  await entrust(page).click()
  await expect.poll(async () => (await calls(page)).length).toBe(1)
})

test('values the card cannot read whole: no ［任せる］ to press', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', own: '41' }))
  await expect(page.getByRole('group', { name: '書き込みのカード' })).toContainText('カードを読み込めませんでした')
  await expect(entrust(page)).toHaveCount(0)
})

test('the filled page is small on the card, large at one press, and says which part the AI filled; the rows still stand', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', picture: '1' }))
  const card = page.locator('[data-press-card]')
  const small = card.getByRole('button', { name: '大きく見る' }).locator('img')
  await expect(small).toBeVisible()
  expect((await small.boundingBox())!.height).toBeLessThanOrEqual(162)
  await expect(card).toContainText('青い枠が、AI が入れた所です。')
  await expect(card).toContainText('12,000 円')
  await card.getByRole('button', { name: '大きく見る' }).click()
  const large = page.getByRole('dialog')
  expect((await large.locator('img').boundingBox())!.width).toBeGreaterThan((await small.boundingBox())!.width)
  expect(await calls(page)).toEqual([])
  await large.getByRole('button', { name: '閉じる' }).click()
  await press(page).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
  await expect(page.locator('[data-filled-picture]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('fields that are not on it are counted; one that could not be taken is said, on both cards that ask', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', press: '1', picture: 'cut' }))
  await expect(page.locator('[data-filled-picture]')).toContainText('ほか 3 か所は写っていません。')
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', ask: 'unseen', picture: '1' }))
  await expect(page.locator('[data-promise-ask] [data-filled-picture] img')).toBeVisible()
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', ask: 'unseen', picture: 'failed' }))
  await expect(page.locator('[data-promise-ask]')).toContainText('入力した画面は写せませんでした。')
})

test('［書いてよい］ over a long written text counts once all of it has been on screen; where it goes stands above the text', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 500 })
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', ask: 'long' }))
  const card = page.locator('[data-promise-ask]')
  const allow = card.getByRole('button', { name: '書いてよい' })
  await allow.evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect(allow).not.toHaveAttribute('aria-disabled', 'true')
  await allow.click()
  await expect(card).toContainText('まだ表示していない値がある')
  expect(await calls(page)).toEqual([])
  // The text is framed, so no line of it passes for a row of the card, and the real destination comes first.
  await expect(card.locator('[data-written-value]')).toHaveCount(2)
  const to = (await card.getByText('送り先　shop.example.test').boundingBox())!
  expect(to.y).toBeLessThan((await card.locator('[data-written-value]').first().boundingBox())!.y)
  const rows = await card.locator('[data-row-piece]').count()
  for (let i = 0; i < rows; i++) await card.locator('[data-row-piece]').nth(i).evaluate(el => new Promise(r => { el.scrollIntoView({ block: 'center' }); requestAnimationFrame(() => requestAnimationFrame(r)) }))
  await allow.scrollIntoViewIfNeeded()
  await expect(allow).not.toHaveAttribute('aria-disabled', 'true')
  await allow.click()
  await expect.poll(() => calls(page)).toEqual(['allowBrowserWrite 4 true'])
})

test('a long text the preview wrote is framed on the card ［任せる］ lets go', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', values: 'long' }))
  await expect(page.locator('[data-write-phase="ready"] [data-written-value]')).toContainText('本文の 40 行目です。')
})
