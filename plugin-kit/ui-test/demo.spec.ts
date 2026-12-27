/**
 * The demo's script (`demo/script.yaml`) as a screen test: `acb-kit test-ui` exports the demo HTML — the real ACB app
 * (its chat, its send confirmation, its plugin frame) with the plugin's screen inside — and plays it in Chromium the
 * way a client would open it (a file, no server), so a script that no longer matches the plugin's screens fails the
 * plugin's CI instead of failing in front of a client.
 */
import { copyFileSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { buildDemo } from '../src/demo/export'
import { demoPieces } from '../src/demo/pieces-built'
import { readDemoScript } from '../src/demo/script'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/preview-server'
import { pluginUnderTest } from './fixtures'

const script = process.env.ACB_KIT_DEMO
if (!script) throw new Error('ACB_KIT_DEMO が要ります（acb-kit test-ui から動かしてください）')
const { dir, data } = pluginUnderTest()
const read = (() => { const loaded = loadPlugin(dir, data); return readDemoScript(script, loaded, slotsOf(loaded)) })()
if (!read.ok) throw new Error(read.problems.join('\n'))
const steps = read.script.steps.length
const hasAi = read.script.steps.some(s => s.ai)
const hasRuns = read.script.runs.length > 0
/** AI runs play between a press and what it shows: a step may wait for a few of them. */
const settleMs = hasRuns ? 40_000 : 10_000
test.beforeEach(() => { test.setTimeout(hasRuns ? 240_000 : 60_000) })
// The real app's page is built once (then cached); a busy machine takes minutes for it, which is no test's own time.
test.beforeAll(() => { test.setTimeout(600_000); demoPieces() })

/** Export the demo to a file and open it as a client would; every request and console error is kept. */
async function openDemo(page: Page, from: { dir: string; data: string; notYet?: string[][] } = { dir, data }) {
  const out = join(mkdtempSync(join(tmpdir(), 'acb-kit-demo-')), 'demo.html')
  writeFileSync(out, await buildDemo({ ...from, script: script! }))
  const requests: string[] = []
  const errors: string[] = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(e.message))
  // Every request the browser really tries to send (one the page's policy refuses never gets here), kept and stopped.
  await page.route('**/*', route => {
    const url = route.request().url()
    if (/^(?:file|data|about|blob):/.test(url)) return route.continue()
    requests.push(url)
    return route.abort()
  })
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto(pathToFileURL(out).href)
  return { requests, errors }
}

/** The plugin's screen: the real plugin frame, its page written in the demo (srcdoc), made from the package. */
const FRAME = 'iframe[sandbox="allow-scripts"][srcdoc][data-demo-screen]'
/** The core's send confirmation: the real mail card in a dialog. */
const SHEET = '[role="dialog"]'
const sheetButton = (page: Page, name: string) => page.locator(SHEET).getByRole('button', { name, exact: true })

/** The guide's drawer: the questions the consult answers, and the viewer's notes. */
const openMore = (page: Page) => page.locator('#demo-more').click()
/** On from ACB's own places the story starts in, to the first step on the plugin's screen. */
async function toScreen(page: Page) {
  for (let i = 0; read.ok && read.script.steps[i].app; i++) { await stepIs(page, i); await page.locator('#next').click(); await stepIs(page, i + 1) }
}
const stepIs = async (page: Page, i: number) => {
  await expect(page.locator('#step-count')).toHaveText(`${i + 1} / ${steps}`, { timeout: settleMs })
  await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', { timeout: settleMs })
}

test('今のアプリではまだ動かない手順にだけ、入った時から「これから使えるようになります」と出る', async ({ page }) => {
  test.skip(!read.ok || steps < 2 || !!read.script.steps[0].already || hasRuns, '印を試せる台本ではない')
  await openDemo(page, { dir, data, notYet: [['AI の一言']] })
  await stepIs(page, 0)
  await expect(page.locator('#not-yet')).toHaveText('これから使えるようになります')
  await page.locator('#next').click()
  await stepIs(page, 1)
  await expect(page.locator('#not-yet')).toHaveCount(0)
})

test('台本どおりに［次へ］だけで最後まで進み、どの手順でも画面が台本と合う', async ({ page }) => {
  const { requests, errors } = await openDemo(page)
  for (let i = 0; i < steps; i++) {
    await stepIs(page, i)
    await page.getByRole('button', { name: i === steps - 1 ? 'おしまい' : '次へ' }).click()
  }
  await expect(page.locator('#step-title')).toHaveText('おしまい')
  expect(errors).toEqual([])
  expect(requests).toEqual([])
})

test('デモは本物の ACB の画面: 左に「とまり」、右に「AIへの相談」がある', async ({ page }) => {
  await openDemo(page)
  await expect(page.locator('[data-destination-strip] [data-destination="tomari"]')).toBeVisible({ timeout: settleMs })
  await expect(page.locator('.cm-content').first()).toBeVisible()
  await expect(page.locator('[data-destination-strip] [data-destination^="plugin:"]')).toBeVisible()
  // とまり opens as a working conversation, not as one that could not be read.
  await page.locator('[data-destination-strip] [data-destination="tomari"]').click()
  await expect(page.getByText('とまりが覚えていること').first()).toBeAttached()
  await expect(page.getByText('会話を読み込めませんでした')).toHaveCount(0)
})

test('窓を狭くしても（1024・390）、案内は上のまま、ACB の画面が幅いっぱいに見える', async ({ page }) => {
  await openDemo(page)
  await stepIs(page, 0)
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 850 })
    const guide = (await page.locator('#demo-guide').boundingBox())!
    expect(guide.width).toBe(width)
    expect(guide.height).toBeLessThan(300)
    await expect(page.getByRole('button', { name: '次へ' })).toBeVisible()
  }
})

test('光っているボタンを見る人が自分で押しても、台本どおりに進む', async ({ page }) => {
  const { requests, errors } = await openDemo(page)
  const frame = page.frameLocator(FRAME)
  for (let i = 0; i < steps; i++) {
    await stepIs(page, i)
    const step = read.ok ? read.script.steps[i] : null
    if (step?.press || step?.consult) {
      // Every button the script names glows, once, for the viewer to press: on the screen, on the core's sheet
      // (outside the screen) or among the side consult's questions.
      if (step.press && 'sheet' in step.press) {
        // The core's own confirmation, as a member presses it: ［この内容で送る］.
        // It counts a press only once it has been in view a moment.
        await sheetButton(page, 'この内容で送る').scrollIntoViewIfNeeded()
        await expect(sheetButton(page, 'この内容で送る')).toBeEnabled({ timeout: settleMs })
        if (step.press.sheet === 'やめる') await page.locator(SHEET).getByRole('button', { name: '閉じる' }).click()
        else if (step.press.sheet === 'この下書きを捨てる') await sheetButton(page, '捨てる').click()
        else {
          await sheetButton(page, 'この内容で送る').click()
        }
      } else {
        const press = step.press && !('sheet' in step.press) ? step.press : null
        // On the screen, or around it: the guide's question, ACB's own button.
        const target = step.consult ? page.locator('#demo-guide [data-acb-demo-target]')
          : press && 'app' in press ? page.locator('.demo-acb [data-acb-demo-target]')
            : frame.locator('[data-acb-demo-target]')
        await expect(target).toHaveCount(1, { timeout: settleMs })
        const fill = press && 'fill' in press ? press.fill : undefined
        if (press && 'first' in press && press.first) await target.click()
        for (const [name, value] of Object.entries(fill ?? {})) await frame.getByLabel(name, { exact: true }).fill(value)
        if (press && 'enter' in press && press.enter) await frame.getByLabel(Object.keys(fill ?? {}).at(-1)!, { exact: true }).press('ControlOrMeta+Enter')
        if (!press || !fill || ('button' in press && press.button)) {
          await expect(target).toBeEnabled()
          // Headless Chromium may hand a click to the screen's frame element before the frame takes input (no click
          // reaches the screen): pressed again until the guide hears it, as a person would press again.
          await expect(async () => {
            if (await page.locator('#demo-guide[data-pressed="true"]').count()) return
            await target.click({ timeout: 2000 })
            await expect(page.locator('#demo-guide[data-pressed="true"]')).toHaveCount(1, { timeout: 1500 })
          }).toPass({ timeout: settleMs })
        }
      }
      await expect(page.locator('#check')).toHaveText(/台本どおりです/, { timeout: settleMs })
    }
    await page.getByRole('button', { name: i === steps - 1 ? 'おしまい' : '次へ' }).click()
  }
  await expect(page.locator('#step-title')).toHaveText('おしまい')
  expect(errors).toEqual([])
  expect(requests).toEqual([])
})

test('AI の出力（記録）を使う手順は、記録だと分かる印をつけて見せる', async ({ page }) => {
  test.skip(!hasAi, '台本に AI の出力（記録）を使う手順がありません')
  await openDemo(page)
  for (let i = 0; i < steps; i++) {
    await stepIs(page, i)
    if (await page.locator('#ai').isVisible()) { await expect(page.locator('#ai .badge')).toHaveText('AI の出力（記録）'); return }
    await page.getByRole('button', { name: '次へ' }).click()
  }
  throw new Error('AI の出力（記録）の印が一度も出ませんでした')
})

test('AI の実行: 送る前の確かめは本物のメールのカードで、プラグインの画面の外に出る。閉じても送らず、何も外へ出ない', async ({ page }) => {
  const at = read.ok ? read.script.steps.findIndex(s => s.press && 'sheet' in s.press) : -1
  test.skip(at < 0, '台本に本体の確かめの窓を押す手順がありません')
  const { requests, errors } = await openDemo(page)
  for (let i = 0; i < at; i++) { await stepIs(page, i); await page.getByRole('button', { name: '次へ' }).click() }
  await expect(page.locator(SHEET)).toBeVisible({ timeout: settleMs })
  // The confirmation is the core's (the real mail card), never inside the plugin's frame.
  await expect(page.frameLocator(FRAME).locator('[role="dialog"]')).toHaveCount(0)
  await expect(page.locator(SHEET)).toContainText('プラグインの画面からは送れません')
  await expect(sheetButton(page, 'この内容で送る')).toBeVisible()
  // Closing only closes it: the run still waits, and nothing was sent.
  await page.locator(SHEET).getByRole('button', { name: '閉じる' }).click()
  await expect(page.locator(SHEET)).toBeHidden()
  expect(errors).toEqual([])
  expect(requests).toEqual([])
})

test('AI の実行: 見る人が台本より先に窓で送っても、次の窓の手順はそれを自分の分として進み、最後まで行ける', async ({ page }) => {
  const at = read.ok ? read.script.steps.findIndex(s => s.press && 'sheet' in s.press) : -1
  test.skip(at < 1, '台本に、前の手順のあとで本体の確かめの窓を押す手順がありません')
  const { requests, errors } = await openDemo(page)
  for (let i = 0; i < at; i++) {
    await stepIs(page, i)
    if (i < at - 1) await page.getByRole('button', { name: '次へ' }).click()
  }
  // Still on the step before: the viewer presses its own button, the run goes on to the send and the sheet opens by
  // itself — and the viewer presses the sheet's button ahead of the script.
  await page.frameLocator(FRAME).locator('[data-acb-demo-target]').click()
  // It counts a press only once it has been in view a moment.
  await sheetButton(page, 'この内容で送る').scrollIntoViewIfNeeded()
  await expect(sheetButton(page, 'この内容で送る')).toBeEnabled({ timeout: settleMs })
  await sheetButton(page, 'この内容で送る').click()
  for (let i = at - 1; i < steps; i++) {
    await stepIs(page, i)
    await page.getByRole('button', { name: i === steps - 1 ? 'おしまい' : '次へ' }).click()
  }
  await expect(page.locator('#step-title')).toHaveText('おしまい', { timeout: settleMs })
  expect(errors).toEqual([])
  expect(requests).toEqual([])
})

test('相談は本物の ACB の「AIへの相談」が受け、台本の答えだけを出し、その文はプラグインの画面に入らない', async ({ page }) => {
  test.skip(!read.ok || read.script.consult.length === 0, '台本に consult がありません')
  const first = read.ok ? read.script.consult[0] : null
  // An answer `about` one record is only true with that record open: asked on another screen, the demo says which
  // record to open instead (as the real consultation would), never the scripted answer.
  if (first!.about) {
    await openDemo(page)
    await toScreen(page)
    await openMore(page)
    await page.locator('#consult-asks button', { hasText: first!.q }).first().click()
    await expect(page.getByText('開いてから聞いてください').first()).toBeVisible({ timeout: settleMs })
    await expect(page.getByText(first!.a.slice(0, 20))).toHaveCount(0)
  }
  // Asked where the script asks it (the step opens the record the answer is about).
  await openDemo(page)
  const at = read.ok ? read.script.steps.findIndex(s => s.consult === first!.q) : -1
  if (at >= 0) { for (let i = 0; i < at; i++) { await stepIs(page, i); await page.locator('#next').click() } }
  else await toScreen(page)
  await openMore(page)
  await page.locator('#consult-asks button', { hasText: first!.q }).first().click()
  // The answer is in ACB's own chat (the page), never in the plugin's frame.
  await expect(page.getByText(first!.a.slice(0, 20)).first()).toBeVisible({ timeout: settleMs })
  await expect(page.frameLocator(FRAME).locator('body')).not.toContainText(first!.a)
  await expect(page.frameLocator(FRAME).locator('body')).not.toContainText(first!.q)
})

test('相談の AI の印は、アプリの相談の道（consult.events）でプラグインの画面に届いて描かれる', async ({ page }) => {
  // The step whose consult hands the screen a mark: the screen shows that record then, so the app lets the mark through.
  const at = read.ok ? read.script.steps.findIndex(s => s.consult && read.script.consult.find(c => c.q === s.consult)?.does.some(d => d.show)) : -1
  test.skip(at < 0, '台本の手順に、画面に印を出す道具（does の show）を使う相談がありません')
  const item = read.ok ? read.script.consult.find(c => c.q === read.script.steps[at].consult)! : undefined
  await openDemo(page)
  for (let i = 0; i < at; i++) { await stepIs(page, i); await page.locator('#next').click() }
  // stepIs checks the step's `then` on the screen: what the mark draws there, which only the app's own consult.events
  // can have handed it (no stand-in answers that op any more).
  await stepIs(page, at)
  expect(item!.does.some(d => d.show)).toBe(true)
})

test('感想は画面ごとに残り、JSON のファイルとして手元に書き出される（どこにも送らない）', async ({ page }) => {
  const { requests } = await openDemo(page)
  await stepIs(page, 0)
  await openMore(page)
  await page.getByLabel('ここが分かりにくい').fill('このボタンで何が起きるのか分からない')
  await page.getByRole('button', { name: 'この画面の感想を残す' }).click()
  await page.getByRole('button', { name: '次へ' }).click()
  await stepIs(page, 1)
  await page.getByLabel('ここが分かりにくい').fill('AI の案がどこから来たのか知りたい')
  await page.getByRole('button', { name: 'この画面の感想を残す' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'ファイルに書き出す' }).click()])
  const body = JSON.parse(readFileSync(await download.path(), 'utf8'))
  expect(body.kind).toBe('acb-kit/demo-feedback')
  expect(body.notes.map((n: { step: number; text: string }) => [n.step, n.text])).toEqual([
    [1, 'このボタンで何が起きるのか分からない'],
    [2, 'AI の案がどこから来たのか知りたい'],
  ])
  expect(body.notes.every((n: { screen: string }) => n.screen.length > 0)).toBe(true)
  // ［最初から］ starts the demo again and keeps what the viewer wrote.
  await page.getByRole('button', { name: '最初から' }).click()
  await stepIs(page, 0)
  await openMore(page)
  await expect(page.getByText('2 件', { exact: true })).toBeVisible()
  expect(requests).toEqual([])
})

test('画面が外へつなごうとしても、デモの決まりが止めて外には何も出ない', async ({ page }) => {
  // Break it once: a copy of the plugin whose first screen fetches, loads an outside image and an outside script.
  const work = mkdtempSync(join(tmpdir(), 'acb-kit-demo-leak-'))
  const copy = join(work, basename(dir))
  cpSync(dir, copy, { recursive: true })
  copyFileSync(data, join(work, basename(data)))
  // The practice connector the sample names (`real.connector`, beside it): without it a plugin that writes outside has no
  // objects, and a script's 「外のサービスでの見え方」 would be refused.
  const connector = (JSON.parse(readFileSync(data, 'utf8')) as { real?: { connector?: string } }).real?.connector
  if (connector) cpSync(join(dirname(data), connector), join(work, connector), { recursive: true })
  const entry = readFileSync(join(copy, 'plugin.yaml'), 'utf8').match(/entry:\s*(ui\/[\w./-]+\.html)/)![1]
  writeFileSync(join(copy, 'ui', 'leak.js'), "fetch('https://leak.example/fetch').catch(() => {}); const i = new Image(); i.src = 'https://leak.example/img.png'\n")
  const html = readFileSync(join(copy, entry), 'utf8')
  writeFileSync(join(copy, entry), html.replace('</head>', '<script src="./leak.js"></script><script src="https://leak.example/x.js"></script></head>'))
  const { requests, errors } = await openDemo(page, { dir: copy, data: join(work, basename(data)) })
  await stepIs(page, 0)
  await toScreen(page)
  await page.waitForTimeout(500)
  expect(requests).toEqual([])
  expect(errors.filter(e => /Content Security Policy/i.test(e)).length).toBeGreaterThanOrEqual(3)
})

test('画面が台本と合わなくなったデモは、そこで止まって合わないところを言う', async ({ page }) => {
  // Break it once: a script whose first step expects a text the screen never shows.
  const first = read.ok ? read.script.steps[0] : null
  const stale = join(mkdtempSync(join(tmpdir(), 'acb-kit-demo-stale-')), 'script.yaml')
  writeFileSync(stale, [
    'title: 古くなった台本', `plugin: ${read.ok ? read.script.plugin : ''}`, 'steps:',
    `  - { title: 開く, as: ${first!.as}, screen: "${first!.screen.label}", shows: [この文字はどの画面にも出ない] }`,
    '  - { title: つぎ }',
  ].join('\n'))
  const out = join(mkdtempSync(join(tmpdir(), 'acb-kit-demo-')), 'demo.html')
  writeFileSync(out, await buildDemo({ dir, data, script: stale }))
  await page.goto(pathToFileURL(out).href)
  await expect(page.locator('#check')).toHaveAttribute('data-state', 'ng', { timeout: 15_000 })
  await expect(page.locator('#check')).toContainText('この文字はどの画面にも出ない')
  await page.getByRole('button', { name: '次へ' }).click()
  await expect(page.locator('#step-count')).toHaveText('1 / 2')
})
