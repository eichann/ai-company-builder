/**
 * 法人営業（見本）: the exported demo off the script — the viewer's own order, the other answers, the buttons the script does
 * not press. The script itself, with ［次へ］ and by hand, is played by ui-test/demo.spec.ts.
 * Run by `acb-kit test-ui sample-sales-desk/sample-sales-desk@0.1.0 --specs sample-sales-desk/tests/ui`.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { buildDemo, demoHost } from '../../../src/demo/export'
import { pluginUnderTest } from '../../../ui-test/fixtures'

test.use({ actionTimeout: 20_000 })
test.beforeAll(() => { test.setTimeout(600_000); demoHost() })
test.beforeEach(() => { test.setTimeout(240_000) })
const WAIT = { timeout: 40_000 }
const frame = (page: Page) => page.frameLocator('iframe[sandbox="allow-scripts"][title="法人営業"]')
const press = (page: Page, name: string) => frame(page).getByRole('button', { name, exact: true }).click()
const sees = (page: Page, text: string) => expect(frame(page).getByText(text).first()).toBeVisible(WAIT)
const send = async (page: Page) => { await page.locator('.cm-content:visible').first().focus(); await page.keyboard.press('ControlOrMeta+Enter') }

/** The demo as a file, with the plugin's tab opened by the viewer instead of through the notice. */
async function open(page: Page): Promise<string[]> {
  const out = join(mkdtempSync(join(tmpdir(), 'acb-kit-desk-')), 'demo.html')
  writeFileSync(out, await buildDemo({ ...pluginUnderTest(), script: process.env.ACB_KIT_DEMO! }))
  const errors: string[] = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(pathToFileURL(out).href)
  await page.locator('[data-destination^="plugin:"]').click(WAIT)
  await sees(page, '段階ごとの見込み')
  // A press in the first instants of a frame's life never reaches it (the browser does not route the pointer there yet).
  const body = frame(page).locator('body')
  await expect(async () => { await page.mouse.move(5, 300); await body.hover(); expect(await body.evaluate(b => b.matches(':hover'))).toBe(true) }).toPass(WAIT)
  return errors
}

test('お知らせは1件のまま中身が進み、押すと案件の「商談のあと」が開く', async ({ page }) => {
  await open(page)
  await page.locator('[data-destination="inbox"]').click()
  await page.locator('button', { hasText: 'お知らせ' }).first().click()
  const rows = page.locator('[data-inbox-row]')
  await expect(rows).toHaveText([/AI が読み始めました/], WAIT)
  await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', WAIT)
  await page.locator('#next').click()
  await expect(rows).toHaveText([/3か所直しました（HubSpot・係数表）/], WAIT)
  await rows.getByRole('button').first().click()
  await sees(page, 'AI が 3 か所を変えました')
})

test('直した値は前の値をたどれ、外のサービスのセルも変わる。戻した欄は、AI の理由だと分かる', async ({ page }) => {
  const errors = await open(page)
  await press(page, 'みなと商事 受発注の見える化')
  await press(page, '外での見え方を見る')
  const outside = page.frameLocator('iframe[title="外のサービスでの見え方（デモ）"]')
  await expect(outside.locator('tr[data-here]')).toContainText('1,440,000', WAIT)
  await press(page, '180万円')
  await frame(page).getByLabel('金額（万円）').fill('150')
  await press(page, '直す')
  await expect(frame(page).locator('[data-field=amount]')).toContainText(/120万円.*180万円.*150万円/s, WAIT)
  await expect(outside.locator('tr[data-here]')).toContainText('1,200,000', WAIT)
  await frame(page).locator('[data-field=confidence]').getByRole('button', { name: '元に戻す' }).click()
  await expect(frame(page).locator('[data-field=confidence]')).toContainText('AI が「A」にした理由（佐藤さんが B に戻しました）', WAIT)
  await expect(outside.locator('tr[data-here]')).toContainText('750,000', WAIT)
  // The mark the consultation puts on the plugin's screen (the answer itself stays in ACB's chat).
  await page.locator('#demo-more').click()
  await page.locator('#consult-asks button').first().click()
  await expect(frame(page).locator('[data-marked]')).toContainText('まだ会議に出ていません', WAIT)
  expect(errors).toEqual([])
})

test('ほかの案件・ほかの答え・差し戻しでも、行き止まりにならない', async ({ page }) => {
  const errors = await open(page)
  // Another deal: what is not there yet says why.
  await press(page, 'しおかぜ倉庫 在庫の連携')
  await sees(page, 'まだ、商談のあとの反映がありません')
  await press(page, '提案書')
  await sees(page, '商談が終わって議事録が届くと、作り始められます')
  await press(page, '見積')
  await press(page, 'この見積に決める')
  await sees(page, 'この見積に決めてあります')

  await press(page, '案件の一覧')
  await press(page, 'みなと商事 受発注の見える化')
  await press(page, 'お礼のメール')
  await expect(frame(page).getByRole('button', { name: '確かめて送る' })).toBeDisabled()
  await sees(page, '提案書ができると送れます')

  // The other answer, and another passage.
  await press(page, '提案書')
  await press(page, '提案書を作り始める')
  await press(page, '分けた案で作る')
  await sees(page, '業務部から、2回に分けて始める案')
  await press(page, '費用の段落')
  await press(page, '短くしてもらう')
  await expect(page.locator('.cm-content:visible').first()).toContainText('「費用」の段落')
  await send(page)
  await expect(frame(page).locator('[data-block=cost][data-changed]')).toBeVisible(WAIT)
  await press(page, '前の文を見る')

  // Sent back, asked again, approved.
  await press(page, '見積')
  await frame(page).getByLabel('割引（%）', { exact: true }).fill('20')
  await press(page, '承認をお願いする')
  await page.getByRole('button', { name: '差し戻す' }).click()
  await sees(page, '差し戻されました')
  await press(page, 'もう一度お願いする')
  await page.getByRole('button', { name: '承認する' }).click()
  await sees(page, '承認されました（')
  // Another quote decided since: the old approval does not stand for this one.
  await frame(page).getByLabel('割引（%）', { exact: true }).fill('5')
  await press(page, 'この見積に決める')
  await sees(page, 'この見積に決めてあります')
  await frame(page).getByLabel('割引（%）', { exact: true }).fill('20')
  await sees(page, '15%を超えるので、高橋さんの承認が要ります')

  // Thrown away in ACB's window, then checked and sent: only the window sends.
  await press(page, 'お礼のメール')
  const sheet = page.getByRole('dialog')
  await press(page, '確かめて送る')
  await sheet.getByRole('button', { name: '捨てる' }).click()
  await sees(page, '送らずに止めました')
  await press(page, '確かめて送る')
  await sheet.getByRole('button', { name: '確かめて送る' }).click()
  await sheet.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(frame(page).locator('.send-box')).toContainText('見積の返事を待つ（1/16 まで）', WAIT)
  expect(errors).toEqual([])
})

test('［次へ］は、見る人が残したもの（ほかの案件のお願い・開いた欄・絞り込み・一覧）があっても、台本のとおりに進む', async ({ page }) => {
  const errors = await open(page)
  const step = (n: number) => expect(page.locator('#step-count')).toContainText(`${n} /`, WAIT)
  const next = async (to: number) => { await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', WAIT); await page.locator('#next').click(); await step(to) }
  // A request of another deal, left waiting.
  await press(page, 'しおかぜ倉庫 在庫の連携')
  await press(page, '見積')
  await frame(page).getByLabel('割引（%）', { exact: true }).fill('20')
  await press(page, '承認をお願いする')
  for (let n = 2; n <= 4; n++) await next(n)
  // Another field's editor is open when ［次へ］ corrects the amount.
  await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', WAIT)
  await frame(page).locator('[data-field=next_step] button').first().click()
  for (let n = 5; n <= 6; n++) await next(n)
  await expect(frame(page).locator('[data-field=amount]')).toContainText('150万円', WAIT)
  // The list, narrowed to a stage the deal is not in.
  await press(page, '案件の一覧')
  await press(page, '初回の商談の案件だけを見る')
  for (let n = 7; n <= 10; n++) await next(n)
  // The list again when ［次へ］ asks about a passage.
  await press(page, '案件の一覧')
  await next(11)
  await press(page, '提案書')
  await expect(frame(page).locator('[data-block][data-changed]').first()).toBeVisible(WAIT)
  for (let n = 12; n <= 17; n++) await next(n)
  expect(errors).toEqual([])
})
