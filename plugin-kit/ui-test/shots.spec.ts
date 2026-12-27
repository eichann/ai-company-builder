/**
 * `acb-kit test-ui --shots <folder>`: every screen, and every step of the demo's script before and after its press, as
 * pictures with one page to look through them (`index.html`). They judge nothing: a chart that lost its lines passes
 * every other test, and only someone who looks sees it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Page } from '@playwright/test'
import { buildDemo } from '../src/demo/export'
import { guideNow } from '../src/demo/guide-now'
import { readDemoScript } from '../src/demo/script'
import { loadPlugin } from '../src/load'
import { SCREENS_FILE, type PicturedScreen } from '../src/look/command'
import { slotsOf } from '../src/preview-server'
import { lookNotes, readScreen } from '../src/screen-look'
import { expect, pluginUnderTest, test } from './fixtures'

const WIDTHS = [1280, 390]
/** Taller than this is cut (a list of hundreds): the page says so. */
const TALLEST = 6000

interface Shot { file: string; caption: string; cut: boolean }
interface Row { title: string; note: string; shots: Shot[] }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const indexPage = (rows: Row[], count: number) => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>画面の写真</title>
<style>*{box-sizing:border-box}body{font:15px/1.7 system-ui,sans-serif;margin:24px;color:#222;background:#f4f3ef}section{margin:0 0 32px}h2{font-size:17px;margin:0}p{margin:0 0 8px;color:#555}
.row{display:flex;gap:16px;align-items:flex-start;overflow-x:auto}figure{margin:0;flex:0 1 auto;min-width:0}figcaption{font-weight:600}img{display:block;max-width:100%;border:1px solid #ccc;background:#fff}</style></head><body>
<h1>画面の写真（${count} 枚）</h1><p>良し悪しは判定していません。グラフの線・目盛り・文字の重なり・はみ出しを、目で確かめてください。写真を押すと、元の大きさで開きます。</p>
${rows.map(r => `<section><h2>${esc(r.title)}</h2><p>${esc(r.note)}</p><div class="row">${r.shots.map(s => `<figure><figcaption>${esc(s.caption)}${s.cut ? `（長いので ${TALLEST}px で切っています）` : ''}</figcaption><a href="${s.file}"><img src="${s.file}" alt="${esc(`${r.title} ${s.caption}`)}"></a></figure>`).join('')}</div></section>`).join('\n')}
</body></html>
`

/** The screen's frame alone on the page, this size. */
async function fit(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await page.locator('#frame').evaluate((e, [w, h]) => Object.assign(e.style, { position: 'fixed', left: '0', top: '0', zIndex: '9', border: '0', width: `${w}px`, height: `${h}px` }), [width, height])
}

/** As tall as what the screen shows. */
async function shoot(page: Page, width: number, path: string): Promise<boolean> {
  await fit(page, width, 800)
  const tall = await page.frameLocator('#frame').locator('html').evaluate(e => Math.max(e.scrollHeight, document.body.scrollHeight))
  await fit(page, width, Math.min(TALLEST, Math.max(800, tall)))
  await page.locator('#frame').screenshot({ path, animations: 'disabled' })
  return tall > TALLEST
}

test('画面の写真を残す', async ({ kit, page }) => {
  test.setTimeout(600_000)
  const out = process.env.ACB_KIT_SHOTS!
  mkdirSync(out, { recursive: true })
  const rows: Row[] = []
  /** For the look (src/look/command.ts): each place once, as the app's window shows it, with what a machine sees on it. */
  const screens: PicturedScreen[] = []
  const add = async (row: Row, width: number, name: string, caption: string) => {
    const file = `${name}.png`
    row.shots.push({ file, caption, cut: await shoot(page, width, join(out, file)) })
  }
  const home = mkdtempSync(join(tmpdir(), 'acb-kit-shots-'))
  try {
    // One record is enough of a record section: the others are the same page with other values.
    const { dir, data } = pluginUnderTest()
    const loaded = loadPlugin(dir, data)
    const typeOf = new Map(loaded.data.records.map(r => [r.id, r.type]))
    const stateNames = [...new Set(Object.values(loaded.world.types).flatMap(t => t.states))]
    const seen = new Set<string>()
    for (const slot of kit.slots) {
      const { context } = slot.hello
      const place = context?.slot === 'record_section' ? `${slot.entry} ${slot.label.split('—')[0]} ${typeOf.get(context.recordId ?? '')}` : slot.id
      if (seen.has(place)) continue
      seen.add(place)
      const row: Row = { title: slot.label, note: '開いたところ', shots: [] }
      rows.push(row)
      for (const width of WIDTHS) {
        await kit.open(slot.id)
        await kit.settle()
        // Opened again at this width: a screen may lay itself out by the width it starts with.
        await fit(page, width, 800)
        kit.server.bridge.log.length = 0
        await page.locator('button.slot[aria-current=true]').evaluate(b => (b as HTMLButtonElement).click())
        await kit.settle()
        await add(row, width, `screen-${seen.size}-${width}`, `幅 ${width}`)
        if (width === WIDTHS[0]) {
          const body = page.frameLocator('#frame').locator('body')
          const typed = await body.evaluate(b => Array.from(b.querySelectorAll('input, textarea')).flatMap(f => { const i = f as HTMLInputElement; return [i.value, i.placeholder] }).join('\n'))
          screens.push({ file: row.shots.at(-1)!.file, title: slot.label, text: `${await body.innerText()}\n${typed}`, notes: lookNotes(await body.evaluate(readScreen), stateNames) })
        }
      }
    }
    writeFileSync(join(out, SCREENS_FILE), JSON.stringify(screens))
    const script = process.env.ACB_KIT_DEMO
    // `acb-kit look` asks for the screens alone; the demo's runs are still what they show.
    if (script && !process.env.ACB_KIT_SHOTS_SCREENS) {
      const file = join(home, 'demo.html')
      const loaded = loadPlugin(dir, data)
      const read = readDemoScript(script, loaded, slotsOf(loaded))
      if (!read.ok) throw new Error(read.problems.join('\n'))
      writeFileSync(file, await buildDemo({ dir, data, script }))
      // The demo's file is opened from this machine; the test of the screens lets out only the preview's address.
      await page.unroute('**/*')
      // The demo is ACB itself around the screen: pictured whole, as the viewer sees it.
      await page.setViewportSize({ width: WIDTHS[0], height: 800 })
      await page.goto(pathToFileURL(file).href)
      const check = page.locator('#check')
      const said = async (words: RegExp) => {
        await expect(page.locator('#check[data-state=ok], #check[data-state=ng]').filter({ hasText: words })).toBeAttached({ timeout: 30_000 })
        expect(await check.getAttribute('data-state'), await check.innerText()).toBe('ok')
      }
      const snap = async (row: Row, name: string, caption: string) => {
        await page.screenshot({ path: join(out, `${name}.png`), animations: 'disabled' })
        row.shots.push({ file: `${name}.png`, caption, cut: false })
      }
      const pressed = page.locator('#demo-guide[data-pressed="true"]')
      const steps = Number((await page.locator('#step-count').innerText()).split('/')[1])
      for (let i = 1; i <= steps; i++) {
        await expect(page.locator('#step-count')).toHaveText(`${i} / ${steps}`, { timeout: 30_000 })
        await said(/./)
        // A step that plays a site sample is pictured once its window is done, or waits for the person's press.
        await expect.poll(async () => (await guideNow(page)).state, { timeout: 30_000 }).toBe('ok')
        const row: Row = { title: `台本 ${i} / ${steps}「${await page.locator('#step-title').textContent()}」`, note: await page.locator('#step-say').textContent() ?? '', shots: [] }
        rows.push(row)
        // The step's button on the plugin's screen (a question to the consult or the core's sheet is pressed by ［次へ］).
        const frame = page.frameLocator('iframe[data-demo-screen]')
        const target = frame.locator('[data-acb-demo-target]')
        const its = read.script.steps[i - 1].press
        const typed = Object.entries(its && 'fill' in its ? its.fill ?? {} : {})
        const press = /^光っている所/.test(await check.textContent() ?? '') && await target.count() === 1 ? (await target.textContent())?.trim() : undefined
        await snap(row, `demo-${i}-before`, press ? `［${press}］を押す前` : '開いたところ')
        if (press) {
          // Headless Chromium may give the first click to the frame element itself: pressed again until the guide hears it.
          await expect(async () => {
            if (await pressed.count()) return
            // What the step types first, where its fields are open by now.
            for (const [name, value] of typed) { const f = frame.getByLabel(name, { exact: true }); if (await f.count()) await f.fill(value) }
            await target.click({ timeout: 2000 })
            await expect(pressed).toHaveCount(1, { timeout: 1500 })
          }).toPass({ timeout: 30_000 })
          await said(/台本どおりです|見えません/)
          await snap(row, `demo-${i}-after`, `［${press}］を押したあと`)
        }
        const sitePress = page.locator('#site-press')
        if (await sitePress.count()) {
          const button = await sitePress.textContent()
          await sitePress.click()
          await expect(page.locator('html')).toHaveAttribute('data-acb-demo-site', 'done', { timeout: 30_000 })
          await snap(row, `demo-${i}-after`, `［${button}］を押したあと`)
        }
        await page.locator('#next').click()
      }
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
    const count = rows.reduce((n, r) => n + r.shots.length, 0)
    writeFileSync(join(out, 'index.html'), indexPage(rows, count))
    console.log(`画面の写真を ${count} 枚残しました: ${join(out, 'index.html')}\n良し悪しは判定していません。グラフの線・目盛り・はみ出しは、開いて目で確かめてください`)
  }
})
