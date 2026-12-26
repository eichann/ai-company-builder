/**
 * 「確かめて送る」 in the exported demo, as a client opens it: the app's own card, one press, and — for as long as anything
 * says 「送りました」 — the guide's line that a demo sends nothing, in plain sight, on a wide and on a narrow window. Two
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
import { salesDemo, showDemo, type PreparedDemo } from '../../tests/fixtures/prepared-demos'

const root = mkdtempSync(join(tmpdir(), 'acb-kit-demo-prepared-'))
test.afterAll(() => rmSync(root, { recursive: true, force: true }))
// The real app's page is built once (then cached); a busy machine takes minutes for it, which is no test's own time.
test.beforeAll(() => { test.setTimeout(600_000); demoPieces() })
test.setTimeout(240_000)

let n = 0
const place = () => join(root, String(++n))
async function open(page: Page, d: PreparedDemo, size: { width: number; height: number }) {
  const file = join(root, `demo${++n}.html`)
  writeFileSync(file, await buildDemo(d))
  const requests: string[] = []
  const errors: string[] = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    if (/^(?:file|data|about|blob):/.test(route.request().url())) return route.continue()
    requests.push(route.request().url())
    return route.abort()
  })
  await page.setViewportSize(size)
  await page.goto(pathToFileURL(file).href)
  await settled(page)
  return { requests, errors }
}
const settled = (page: Page) => expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', { timeout: 40_000 })
const card = (page: Page) => page.locator('[data-prepared-set]')
const line = (page: Page) => page.locator('#demo-not-sent')
/** Whole on screen, and nothing over it. */
const inPlainSight = (page: Page) => line(page).evaluate(el => {
  const r = el.getBoundingClientRect()
  return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth
    && [[r.left + 4, r.top + 2], [r.right - 4, r.bottom - 2], [r.left + r.width / 2, r.top + r.height / 2]].every(([x, y]) => el.contains(document.elementFromPoint(x, y)))
})
/** Every moment the page says 「送りました」 without the line in plain sight, looked at on every frame from now on. */
const watch = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { unsaid: number; seen: number }
  w.unsaid = 0
  w.seen = 0
  const look = () => {
    if ((document.querySelector('.demo-acb') as HTMLElement | null)?.innerText.includes('送りました')) {
      w.seen++
      const r = document.getElementById('demo-not-sent')?.getBoundingClientRect()
      const on = r && document.elementFromPoint(r.left + 10, r.top + r.height / 2)?.closest('#demo-not-sent')
      if (!on) w.unsaid++
    }
    requestAnimationFrame(look)
  }
  look()
})
const watched = (page: Page) => page.evaluate(() => { const { unsaid, seen } = window as unknown as { unsaid: number; seen: number }; return { unsaid, seen: seen > 0 } })

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`本物のカードを1回押すと「送りました」と出て、その間ずっと「デモなので送っていません」が見えている（幅 ${size.width}）`, async ({ page }) => {
    const { requests, errors } = await open(page, salesDemo(place()), size)
    await expect(card(page)).toContainText('この2件を、まとめて送ります')
    await expect(card(page)).toContainText('見積もりを送る')
    await expect(card(page)).toContainText('本日のお礼')
    // The plugin's own part of the record's page is there too, though no step names it.
    await expect(page.frameLocator('.demo-acb iframe[title="案件の進み"]').getByText('金額').first()).toBeAttached()
    // An AI at work is what corrects a set: not offered where there is none.
    await expect(card(page).getByRole('button', { name: 'AI に直してもらう' })).toHaveCount(0)
    await expect(line(page)).toHaveCount(0)
    await watch(page)
    // The person presses the card's own button.
    const press = card(page).getByRole('button', { name: '確かめて送る' })
    await press.scrollIntoViewIfNeeded()
    await expect(press).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 })
    await press.click()
    await expect(card(page)).toContainText('2件を送りました')
    await expect(card(page).locator('[data-slot-state="sent"]')).toHaveCount(2)
    await expect(line(page)).toContainText('デモなので送っていません')
    expect(await inPlainSight(page)).toBe(true)
    // What became of the press is on view beside it, not above what the page shows.
    await expect(card(page).getByText('2件を送りました')).toBeInViewport({ timeout: 5000 })
    await expect(page.locator('[data-destination-strip]')).toBeVisible()
    await settled(page)
    expect(await watched(page)).toEqual({ unsaid: 0, seen: true })
    // …and on the steps after it.
    await page.locator('#next').click()
    await expect(page.locator('#step-title')).toHaveText('一覧に戻る')
    await settled(page)
    expect(await inPlainSight(page)).toBe(true)
    expect([requests, errors]).toEqual([[], []])
  })
}

test('外のサービスでの見え方は、押した後にだけ変わる（窓の横で幅が足りなくても押せる）', async ({ page }) => {
  const d = salesDemo(place())
  d.change('demo/prepared.yaml', t => t.replace('    shows: [本日のお礼]\n', '    shows: [本日のお礼]\n    outside: deal-000002\n'))
  await open(page, d, { width: 1280, height: 720 })
  await expect(page.locator('#outside-look [data-wrote="true"]')).toHaveCount(0)
  await page.locator('#next').click()
  await expect(page.locator('#outside-look [data-wrote="true"]')).toHaveCount(2, { timeout: 20_000 })
})

test('ほかの人の OK が要る物は待つと出て、押すボタンは無い', async ({ page }) => {
  await open(page, salesDemo(place(), { amount: true }), { width: 1280, height: 800 })
  await expect(card(page)).toContainText('ほかの人の OK を待っています')
  await expect(card(page).getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  await expect(line(page)).toHaveCount(0)
})

test('書き出す前の通し：2つの違う業務が［次へ］だけで最後まで進む。案内の行を隠したデモは書き出さない', async () => {
  expect(await playDemo(await buildDemo(salesDemo(place())))).toEqual([])
  const html = await buildDemo(showDemo(place()))
  expect(await playDemo(html)).toEqual([])
  for (const how of ['display:none', 'opacity:0']) {
    const hidden = await playDemo(html.replace('</style>', `#demo-not-sent{${how}}</style>`))
    expect(hidden.join('')).toContain('「デモなので送っていません」が画面に見えません')
  }
})
