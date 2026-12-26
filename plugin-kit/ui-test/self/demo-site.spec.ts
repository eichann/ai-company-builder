/**
 * A demo step that plays a site sample, in the exported file as a client opens it (src/demo/site/): two unlike fictional
 * sites by their declarations alone, the person's press, ［次へ］ with no press added, the mark that says what the page was
 * made from, a send that is not the script's stopping the step, and nothing leaving the page. Run by the kit's `test:ui`.
 */
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { buildDemo, DemoRefused } from '../../src/demo/export'
import { playDemo } from '../../src/demo/play'
import { makeTempDir } from '../../../shared/testing/temp-dirs'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const root = makeTempDir('acb-kit-demo-site-')
test.afterAll(() => rmSync(root, { recursive: true, force: true }))
test.setTimeout(240_000)

const REQUEST = { dir: join(KIT, 'sample-approval', 'sample-buying@0.1.0'), data: join(KIT, 'sample-approval', 'sample-buying.sample.json'), script: join(KIT, 'sample-approval', 'demo', 'script.yaml') }
/** The other site on another plugin; `recorded`: as if made from what someone showed. */
function training(recorded: boolean) {
  const at = join(root, recorded ? 'recorded' : 'imagined')
  cpSync(join(KIT, 'sample-browser', 'training'), join(at, 'training'), { recursive: true })
  const site = join(at, 'training', 'site.yaml')
  if (recorded) writeFileSync(site, readFileSync(site, 'utf8').replace('from: hearing', 'from: recording\nexpires: 2999-01-31'))
  const values = readFileSync(join(at, 'training', 'values.sample.json'), 'utf8').trim()
  const script = join(at, 'script.yaml')
  writeFileSync(script, `title: 研修に申し込む
plugin: sample-mentor-match
sites: { training: training }
steps:
  - title: 空きを見て申し込む
    say: AI が空きを読み、2 枚の画面に入れます。
    as: u-kimura
    screen: タブ「メンターの候補」
    browser:
      site: training
      pages: [/courses/seats, /entries/new, /entries/survey]
      values: ${values}
  - { title: 申し込みの後 }
`)
  return { dir: join(KIT, 'sample-mentor', 'sample-mentor-match@0.1.0'), data: join(KIT, 'sample-mentor', 'sample-mentor-match.sample.json'), script }
}
async function open(page: Page, html: string) {
  const file = join(root, 'demo.html')
  writeFileSync(file, html)
  const requests: string[] = []
  const errors: string[] = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    if (/^(?:file|data|about|blob):/.test(route.request().url())) return route.continue()
    requests.push(route.request().url())
    return route.abort()
  })
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto(pathToFileURL(file).href)
  return { requests, errors }
}
const next = (page: Page) => page.locator('#next')
const step = (page: Page, n: string) => expect(page.locator('#step-count')).toHaveText(n, { timeout: 20_000 })
const site = (page: Page) => page.locator('#site-window')

test('申請のサイト: 想像の印が出て、AI が入れ、人が押すまで送らず、押すと番号が出て、次の手順で状態を読む', async ({ page }) => {
  const { requests, errors } = await open(page, await buildDemo(REQUEST))
  for (const n of ['1 / 4', '2 / 4']) { await step(page, n); await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', { timeout: 20_000 }); await expect(site(page)).toHaveCount(0); await next(page).click() }
  await step(page, '3 / 4')
  await expect(site(page)).toContainText('想像で作った画面')
  await expect(site(page)).toContainText('本物のサイトではありません')
  await expect(page.locator('#site-press')).toHaveText('申請する', { timeout: 20_000 })
  await expect(page.locator('#site-card')).toContainText('58,000 円')
  const inside = site(page).frameLocator('iframe')
  await expect(inside.getByText('申請を受け付けました')).toHaveCount(0)
  await expect(page.locator('#site-log')).not.toContainText('見本のサイトに送りました')
  await page.locator('#site-press').click()
  await expect(inside.locator('#done-number')).toHaveText('番号：R-0001')
  await expect(page.locator('html')).toHaveAttribute('data-acb-demo-site', 'done')
  // Folded, the mark stays.
  await page.locator('#site-fold').click()
  await expect(site(page).locator('iframe')).toBeHidden()
  await expect(site(page).locator('.site-mark')).toBeVisible()
  await next(page).click()
  await step(page, '4 / 4')
  await expect(page.locator('#site-log')).toContainText('「状態」は「承認済み」と読みました', { timeout: 20_000 })
  await expect(inside.locator('form, button')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-acb-demo-site', 'done')
  await next(page).click()
  await expect(page.locator('#step-title')).toHaveText('おしまい')
  await expect(site(page)).toHaveCount(0)
  expect(errors).toEqual([])
  expect(requests).toEqual([])
})

test('入れている途中や押す前の［次へ］は、1回で残りを済ませて次へ進む（押す数は増えない）', async ({ page }) => {
  const { errors } = await open(page, await buildDemo(REQUEST))
  for (const n of ['1 / 4', '2 / 4', '3 / 4']) { await step(page, n); await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', { timeout: 20_000 }); await next(page).click() }
  await step(page, '4 / 4')
  expect(errors).toEqual([])
})

test('似ていない別のサイトも宣言だけで動く。記録から作った画面は、言葉を確かめるまで書き出さず、印が変わる', async ({ page }) => {
  const imagined = await buildDemo(training(false))
  expect(await playDemo(imagined)).toEqual([])
  const recorded = training(true)
  const refused = await buildDemo(recorded).catch((e: unknown) => e)
  expect(refused).toBeInstanceOf(DemoRefused)
  expect((refused as DemoRefused).message).toMatch(/--words-ok[\s\S]*受講する日/)
  const { requests, errors } = await open(page, await buildDemo({ ...recorded, wordsOk: true }))
  await expect(site(page)).toContainText('見せてもらった画面から')
  await expect(site(page)).toContainText('2999-01-31')
  await expect(site(page)).not.toContainText('想像で作った画面')
  await expect(page.locator('html')).toHaveAttribute('data-acb-demo-site', 'done', { timeout: 30_000 })
  await expect(site(page).frameLocator('iframe').locator('#done-number')).toHaveText('番号：T-0001')
  // Nothing of the sample page can reach out, whatever runs in it.
  expect(errors).toEqual([])
  await site(page).frameLocator('iframe').locator('main').evaluate(() => { new Image().src = 'https://leak.example/x.png' })
  await expect.poll(() => errors.some(e => /Content Security Policy/i.test(e))).toBe(true)
  expect(requests).toEqual([])
})

test('台本と違う中身が送られるデモは、そこで止まり、書き出しの確かめで分かる', async () => {
  const html = await buildDemo(training(false))
  const broken = html.replace('"sent":{"course":"はじめての表計算"', '"sent":{"course":"別の講座"')
  expect(broken).not.toBe(html)
  const said = await playDemo(broken)
  expect(said.join()).toMatch(/手順 1 \/ 2「空きを見て申し込む」: 見本の画面が止まりました（「受講する人を入れる」から、台本と違う中身が送られようとしました）/)
})
