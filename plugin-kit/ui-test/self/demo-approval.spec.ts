/**
 * 「承認のお願い」 in the exported demo, as a client opens it: the app's own card, opened for the one who gives the OK, one
 * press — and from then on the guide says what happened instead of what to press, and that a demo sends nothing. Two
 * unlike works by their declarations alone (tests/fixtures/prepared-demos.ts). Run by the kit's `test:ui`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { buildDemo } from '../../src/demo/export'
import { demoPieces } from '../../src/demo/pieces-built'
import { playDemo } from '../../src/demo/play'
import { classDemo, salesApprovalDemo, salesDemo, type PreparedDemo } from '../../tests/fixtures/prepared-demos'

const root = mkdtempSync(join(tmpdir(), 'acb-kit-demo-approval-'))
test.afterAll(() => rmSync(root, { recursive: true, force: true }))
test.beforeAll(() => { test.setTimeout(600_000); demoPieces() })
test.setTimeout(240_000)

let n = 0
const place = () => join(root, String(++n))
async function open(page: Page, d: PreparedDemo, size: { width: number; height: number }) {
  const file = join(root, `demo${++n}.html`)
  writeFileSync(file, await buildDemo(d))
  await page.setViewportSize(size)
  await page.goto(pathToFileURL(file).href)
  await settled(page)
}
const settled = (page: Page) => expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', { timeout: 40_000 })
const next = async (page: Page, title: string) => { await page.locator('#next').click(); await expect(page.locator('#step-title')).toHaveText(title, { timeout: 40_000 }); await settled(page) }
const card = (page: Page) => page.locator('.demo-acb').getByRole('group', { name: '承認のお願い' })
const say = (page: Page) => page.locator('#step-say')

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`画面で頼んだ定員を、管理する人が本物の承認カードで1回押すと、外での見え方も画面も変わる（幅 ${size.width}）`, async ({ page }) => {
    await open(page, classDemo(place()), size)
    await next(page, '管理する人が承認する')
    await expect(page.locator('#outside-look [data-waiting="true"]')).toHaveCount(1)
    await expect(page.locator('#outside-look [data-wrote="true"]')).toHaveCount(0)
    await expect(card(page)).toContainText('はじめての陶芸')
    // Their words are in it, to be changed or not; the press is theirs.
    await expect(card(page).getByRole('textbox')).toHaveValue('部屋に入る人数です')
    // Behind the card, 決めること has the same request: it does not say there is nothing to decide.
    await expect(page.locator('.demo-acb')).not.toContainText('決めることはありません')
    const press = card(page).getByRole('button', { name: '承認する' })
    await press.scrollIntoViewIfNeeded()
    await press.click()
    // Answered, the app closes the card; the record says what became of it.
    await expect(card(page)).toHaveCount(0)
    await expect(page.frameLocator('.demo-acb iframe[title="教室の進み"]').getByText('140人')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('#demo-not-sent')).toBeVisible()
    await expect(say(page)).toHaveText('定員が 140 になりました。')
    await expect(page.locator('#outside-look [data-wrote="true"]')).toHaveCount(1)
    await settled(page)
    await next(page, '教室の画面にも出ている')
  })
}

test('押した後、案内に「押すと…」が残らない（after を書かない台本でも）。見え方の窓は案内のすぐ下から右側を埋める', async ({ page }) => {
  const d = salesDemo(place())
  d.change('demo/prepared.yaml', t => t.replace('    shows: [本日のお礼]\n', '    shows: [本日のお礼]\n    outside: deal-000002\n'))
  await open(page, d, { width: 1600, height: 950 })
  await expect(say(page)).toHaveText('AI が用意した物を確かめて、1回押します。')
  await expect(page.locator('.demo-acb')).not.toContainText('決めることはありません')
  const [look, guide, app] = await Promise.all(['#outside-look', '#demo-guide', '.demo-acb'].map(async s => (await page.locator(s).boundingBox())!))
  expect([Math.round(look.y), Math.round(look.y + look.height), Math.round(look.x), Math.round(look.x + look.width)]).toEqual([Math.round(guide.height), 950, Math.round(app.x + app.width), 1600])
  const press = page.locator('[data-prepared-set]').getByRole('button', { name: '確かめて送る' })
  await press.scrollIntoViewIfNeeded()
  await expect(press).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 })
  await press.click()
  await expect(page.locator('#demo-not-sent')).toBeVisible()
  await settled(page)
  await expect(say(page)).toHaveText('')
})

test('承認する人が違う台本は、だれが承認するかを言って書き出さない', async () => {
  const d = salesApprovalDemo(place())
  d.change('demo/prepared.yaml', t => t.replace('as: u-ogawa', 'as: u-mori'))
  expect((await playDemo(await buildDemo(d))).join('')).toContain('承認できるのは 小川（営業の責任者） です')
})

test('書き出す前の通し：2つの違う業務が［次へ］だけで、承認の後まで進む', async () => {
  expect(await playDemo(await buildDemo(salesApprovalDemo(place())))).toEqual([])
  expect(await playDemo(await buildDemo(classDemo(place())))).toEqual([])
})

test('ボタンの無い欄は、台本の enter: true で、書いて Enter を押した事になる', async () => {
  const d = classDemo(place())
  d.change('sample-corporate-sales@0.1.0/ui/deal.js', t => t.replace("type: 'number', value: record.fields.seats ?? '' })", "type: 'number', value: record.fields.seats ?? '', onkeydown: e => { if (e.key === 'Enter') askAmount(record, Number(e.target.value)) } })"))
  d.change('demo/prepared.yaml', t => t.replace(', button: 承認を頼む }', ', enter: true }'))
  expect(await playDemo(await buildDemo(d))).toEqual([])
})
