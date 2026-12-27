// A Word or Excel file in the editor, drawn to be read (tests/editor-tabs-ui.tsx?view=not-text): what the member sees of
// main's drawing. What main draws: tests/document-preview.test.ts and document-preview-mac.test.ts.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'
import type { DocumentPreviewResult, PreviewPart, SheetExtent } from '../../shared/document-preview'

const SHEET = '/Users/demo/会社/営業部/売上.xlsx'
const whole: SheetExtent = { lastRow: 3, lastColumn: 3, blankResults: false }
const sheets = (...parts: PreviewPart[]): DocumentPreviewResult => ({ ok: true, kind: 'xlsx', parts })
const draw = (page: Page, result: DocumentPreviewResult, after = 0) =>
  page.evaluate(([p, r, ms]) => (window as unknown as { __acbDraw: (p: string, r: unknown, ms: number) => void }).__acbDraw(p as string, r, ms as number), [SHEET, result, after] as const)
const inside = (page: Page) => page.frameLocator('iframe[title="ファイルの中身"]').locator('body')
const pane = (page: Page) => page.getByTestId('document-preview')
async function opened(page: Page, result: DocumentPreviewResult) {
  const state = await openPreview(page, 'editor-tabs', { view: 'not-text' })
  await draw(page, result)
  await page.getByTitle(SHEET, { exact: true }).click()
  return state
}

test('an Excel file shows its sheets to be read, and nothing of it can be typed in or saved', async ({ page }) => {
  const state = await opened(page, sheets({ name: '一月', html: '<table><tr><td>架空商店</td></tr></table>', extent: whole }, { name: '二月', html: '<p>二月の表</p>', extent: whole }))
  await expect(inside(page)).toContainText('架空商店')
  await expect(pane(page)).toContainText('見るだけの表示です')
  await expect(pane(page).getByRole('status')).toHaveCount(0)
  await page.getByRole('tab', { name: '二月' }).click()
  await expect(inside(page)).toHaveText('二月の表')
  await expect(page.locator('.cm-content')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => (window as unknown as { __acbWrites: unknown[] }).__acbWrites)).toEqual([])
  expectNoPageErrors(state)
})

test('a sheet that is not all there says so with its numbers; one nobody could measure says it may not be', async ({ page }) => {
  const html = '<p>表</p>'
  await opened(page, sheets(
    { name: '長い', html, extent: { lastRow: 20003, lastColumn: 1000, blankResults: false } },
    { name: '式', html, extent: { ...whole, blankResults: true } },
    { name: '不明', html, extent: null },
    { name: 'ちょうど', html, extent: { lastRow: 4096, lastColumn: 256, blankResults: false } },
  ))
  const status = pane(page).getByRole('status')
  await expect(status).toContainText('4,096行目まで表示しています（表は20,003行目まであります）')
  await expect(status).toContainText('左から256列まで表示しています（表は1,000列あります）')
  await page.getByRole('tab', { name: '式' }).click()
  await expect(status).toHaveText('計算の結果が入っていないマスがあり、空に見えます（0 でも空欄でもありません）')
  await page.getByRole('tab', { name: '不明' }).click()
  await expect(status).toContainText('出ていないかもしれません')
  await page.getByRole('tab', { name: 'ちょうど' }).click()
  await expect(status).toHaveCount(0)
})

test('a letter says what its drawing leaves out, and one with nothing left out says nothing', async ({ page }) => {
  const letter = { tracked: false, comments: false, notes: false, joinedDown: false, wordsMissing: false, picturesMissing: false, signs: false }
  const show = (over: Partial<typeof letter> | null, kind: 'docx' | 'doc' = 'docx') =>
    draw(page, { ok: true, kind, parts: [{ html: '<table><tr><td>表</td></tr></table>', letter: over && { ...letter, ...over } }] })
  await opened(page, { ok: true, kind: 'docx', parts: [{ html: '<p>文</p>', letter }] })
  const status = pane(page).getByRole('status')
  await expect(inside(page)).toHaveText('文')
  await expect(status).toHaveCount(0)
  await show({ tracked: true, wordsMissing: true })
  await expect(status).toContainText('変更の履歴が入っています。足した文はふつうの文に見え、消した文は出ていません')
  await expect(status).toContainText('ここに出ていない文字があります')
  // Lines a table takes from its style are not in the drawing: it still stands as a table.
  await expect(inside(page).locator('td')).toHaveCSS('border-top-style', 'solid')
  await show({ picturesMissing: true, signs: true })
  await expect(status).toContainText('ここに出ていない図があります')
  await expect(status).toContainText('チェック印などの記号が、別の字に見えることがあります')
  await show({ comments: true, notes: true, joinedDown: true })
  await expect(status).toContainText('コメントと脚注は出ていません')
  await expect(status).toContainText('縦につながったマスは、分かれて見えます')
  await show(null, 'doc')
  await expect(status).toHaveText('変更の履歴・コメント・脚注などが、出ていないかもしれません')
})

test('nothing in a document runs, asks the internet or leads away; what is not drawn is said', async ({ page }) => {
  const asked: string[] = []
  page.on('request', request => { if (request.url().includes('outside.test')) asked.push(request.url()) })
  await opened(page, sheets({ html: `<html><head><meta http-equiv="refresh" content="0;url=http://outside.test/r"><link rel="stylesheet" href="http://outside.test/l.css"><style>p{background:url(http://outside.test/b)}</style></head>
    <body onload="top.hit=1"><script>top.hit=1</script><p style="background:url(http://outside.test/s)" onclick="top.hit=1">本文</p><a href="http://outside.test/a">行き先</a>
    <img src="http://outside.test/i.png"><img src="Attachment1.pdf"><iframe src="http://outside.test/f"></iframe><form action="http://outside.test/o"><input></form><svg><image href="http://outside.test/g"/></svg></body></html>`, extent: whole }))
  await expect(inside(page)).toContainText('本文')
  await expect(inside(page)).toContainText('行き先')
  await expect(inside(page).getByText('図（ここには出せません）')).toHaveCount(2)
  await expect(inside(page).locator('a, script, iframe, form, input, svg, img, link, meta[http-equiv=refresh], [onclick]')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(asked).toEqual([])
  expect(await page.evaluate(() => (window as unknown as { hit?: number }).hit)).toBeUndefined()
  await expect(page.locator('iframe[title="ファイルの中身"]')).toHaveAttribute('sandbox', '')
})

test('lengths the OS writes without a unit count: a letter keeps its margins and its sizes', async ({ page }) => {
  await opened(page, { ok: true, kind: 'docx', parts: [{ html: '<style>.a.a{padding-left: 80; font-size:24; line-height:1.5}</style><p class="a" style="margin-top:50">幅: 440;</p>' }] })
  const letter = inside(page).locator('p')
  await expect(letter).toHaveText('幅: 440;')
  for (const [name, value] of [['padding-left', '80px'], ['font-size', '24px'], ['line-height', '36px'], ['margin-top', '50px']]) await expect(letter).toHaveCSS(name, value)
})

test('in a narrow column a number is seen whole and words do not lie over the next cell', async ({ page }) => {
  await opened(page, sheets({ html: `<style>td{white-space:pre} table.worksheet{table-layout:fixed} .n.n.n{overflow-x:hidden;text-align:right}</style><table class="worksheet" style="width:60;">
    <col style="width:30;"><col style="width:30;"><tr><td>とても長い取引先の名前</td><td class="n">¥1,234,567,890</td></tr></table>`, extent: whole }))
  const cells = inside(page).locator('td')
  for (const at of [0, 1]) expect(await cells.nth(at).evaluate(cell => cell.scrollWidth <= cell.clientWidth + 1), `cell ${at}`).toBe(true)
  // One line: a number broken in two reads as two.
  expect(await cells.nth(1).evaluate(cell => { const range = document.createRange(); range.selectNodeContents(cell); return range.getClientRects().length })).toBe(1)
})

test('a file changed on disk is drawn anew, and a slow answer about how it was is dropped', async ({ page }) => {
  await opened(page, sheets({ html: '<p>はじめ</p>', extent: whole }))
  await expect(inside(page)).toHaveText('はじめ')
  await draw(page, sheets({ html: '<p>古い答え</p>', extent: whole }), 700)
  await page.waitForTimeout(100)
  await draw(page, sheets({ html: '<p>いまの中身</p>', extent: whole }))
  await expect(inside(page)).toHaveText('いまの中身')
  await page.waitForTimeout(900)
  await expect(inside(page)).toHaveText('いまの中身')
  await draw(page, { ok: false, reason: 'none' })
  await expect(page.getByTestId('not-text')).toContainText('ふだん使っているアプリで開いてください')
})

const openings = (page: Page) => page.evaluate(() => (window as unknown as { __acbOpened: string[] }).__acbOpened)
const button = (page: Page) => page.getByRole('button', { name: 'ふだんのアプリで開く' })

test('［ふだんのアプリで開く］ stands beside what is said to be missing, once, and opens only when pressed', async ({ page }) => {
  await opened(page, sheets({ html: '<p>表</p>', extent: whole }))
  await expect(inside(page)).toHaveText('表')
  await expect(button(page)).toHaveCount(1)
  await draw(page, sheets({ html: '<p>表</p>', extent: { ...whole, lastRow: 9000 } }))
  await expect(pane(page).getByRole('status').locator('..').getByRole('button', { name: 'ふだんのアプリで開く' })).toHaveCount(1)
  await expect(button(page)).toHaveCount(1)
  expect(await openings(page)).toEqual([])
  await button(page).click()
  await expect.poll(() => openings(page)).toEqual([`document:${SHEET}`])
  await expect(page.getByRole('alert')).toHaveCount(0)
  // Not drawn: still offered.
  await draw(page, { ok: false, reason: 'none' })
  await expect(page.getByTestId('not-text').getByRole('button', { name: 'ふだんのアプリで開く' })).toBeVisible()
})

test('a document put aside and written anew by its own app (as Word saves) comes back with what is in it now', async ({ page }) => {
  await opened(page, sheets({ html: '<p>はじめ</p>', extent: whole }))
  await expect(inside(page)).toHaveText('はじめ')
  await page.evaluate(p => (window as unknown as { __acbEmit: (c: unknown[]) => void }).__acbEmit([{ type: 'unlink', path: p }]), SHEET)
  await expect(page.getByTestId('not-text')).toContainText('削除されたか、移動されました')
  await expect(button(page)).toHaveCount(0)
  await page.evaluate(([p, r]) => {
    const w = window as unknown as { __acbDraw: (p: string, r: unknown) => void; __acbEmit: (c: unknown[]) => void }
    w.__acbDraw(p as string, r); w.__acbEmit([{ type: 'add', path: p }])
  }, [SHEET, sheets({ html: '<p>直した後</p>', extent: whole })] as const)
  await expect(inside(page)).toHaveText('直した後')
})
