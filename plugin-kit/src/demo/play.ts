/**
 * The demo tried in Chromium before `export-demo` writes the file, both ways it is opened:
 *
 * - In the app's own HTML viewer: the script from the first step to the last by ［次へ］, under that viewer's rules as the
 *   app has them (`docFrameCsp`: no origin, so no storage; no address in a frame; nothing from outside). Demos used to be
 *   tried only as a file, and were a blank page in the app.
 * - As a file in an ordinary browser: the first step, which is all that differs (the page keeps its storage there).
 *
 * A button or a text the script names and the screens do not have is told here, not in front of a client.
 */
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { docFrameCsp, docFramePolicy, docSessionRequestAllowed } from '../../../client/shared/doc-frame'
import { guideNow } from './guide-now'

const STEP_MS = 30_000
/** A demo that is going to start has drawn its guide long before this, on a busy machine too. */
const START_MS = 20_000
/** Stands for the viewer's own address (Chromium outside the app does not know its scheme). */
const VIEWER_PAGE = 'https://viewer.invalid/demo.html'
const IN_VIEWER = 'アプリの HTML の表示で開くと、'

/** Open the demo as the app's HTML viewer does: its policy on the answer, and nothing but the page itself let through. */
export async function openInViewer(page: Page, html: string): Promise<void> {
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === VIEWER_PAGE) return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': docFrameCsp(docFramePolicy('0'.repeat(32))) }, body: html })
    return docSessionRequestAllowed(url) ? route.continue() : route.abort()
  })
  await page.goto(VIEWER_PAGE)
}
/**
 * The viewer refuses every address a frame is sent to (`docViewNavigationAllowed`): a screen is written in the page
 * (`srcdoc`), the one kind that opens none. The frames the page has now that are not.
 */
const framesRefused = (page: Page) => page.frames().filter(f => f !== page.mainFrame() && !/^about:/.test(f.url() || 'about:blank')).map(f => f.url().split(':')[0])

/** Until the demo has drawn itself; what went wrong when it never does (a blank page says nothing by itself). */
async function started(page: Page, errors: string[], ms: number): Promise<string | null> {
  try { await page.locator('#step-count').waitFor({ timeout: ms }); return null } catch { return `何も出ません${errors.length ? `（${errors[0].slice(0, 200)}）` : ''}` }
}
const errorsOf = (page: Page) => { const errors: string[] = []; page.on('pageerror', e => errors.push(e.message)); return errors }

/**
 * What does not match, in the FDE's words; none when the script reaches its end. `notYet` is told what each step played
 * that today's app does not do yet (not-yet.ts), as the page itself marked it.
 */
export async function playDemo(html: string, startMs = START_MS, notYet: (bySteps: string[][]) => void = () => {}): Promise<string[]> {
  let browser: Browser
  try { browser = await chromium.launch() } catch (err) {
    return [`台本を通すブラウザを開けません（${String(err instanceof Error ? err.message : err).split('\n')[0]}）。plugin-kit のフォルダで npx playwright install chromium をしてからもう一度。確かめずに書き出すなら --no-play`]
  }
  try {
    const viewer = await browser.newContext()
    const wrong = await playThrough(viewer, html, startMs, notYet)
    if (wrong.length > 0) return wrong
    return await opensAsFile(await browser.newContext(), html, startMs)
  } finally { await browser.close() }
}

/** The first step of the demo opened from a file. */
async function opensAsFile(context: BrowserContext, html: string, startMs: number): Promise<string[]> {
  const home = mkdtempSync(join(tmpdir(), 'acb-kit-play-'))
  try {
    const file = join(home, 'demo.html')
    writeFileSync(file, html)
    const page = await context.newPage()
    const errors = errorsOf(page)
    await page.goto(pathToFileURL(file).href)
    const blank = await started(page, errors, startMs)
    if (blank) return [`ブラウザでファイルを開くと、${blank}`]
    const until = Date.now() + STEP_MS
    for (;;) {
      const s = await guideNow(page)
      if (s.state === 'ok') return []
      if (s.state === 'ng' || Date.now() > until) return [`ブラウザでファイルを開くと、手順 ${s.count}「${s.title}」が整いません（${s.check}）`]
      await new Promise(r => setTimeout(r, 50))
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
}

const NOT_SAID = '［確かめて送る］を押した後に、案内の「デモなので送っていません」が画面に見えません（本物に送ったように見えるデモは書き出しません）'
/** Something was pressed to go, and the guide's line that nothing did is not in plain sight. */
const pressedUnsaid = (page: Page): Promise<boolean> => page.evaluate(() => {
  if (document.documentElement.dataset.acbDemoPressedSend !== 'true') return false
  const line = document.getElementById('demo-not-sent')
  const r = line?.getBoundingClientRect()
  if (!line || !r || r.width === 0 || !line.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || !line.textContent?.includes('送っていません')) return true
  return [r.top + 2, r.bottom - 2].some(y => !line.contains(document.elementFromPoint(r.left + Math.min(20, r.width / 2), y)))
})

async function playThrough(context: BrowserContext, html: string, startMs: number, notYet: (bySteps: string[][]) => void): Promise<string[]> {
  const page = await context.newPage()
  const errors = errorsOf(page)
  await openInViewer(page, html)
  const blank = await started(page, errors, startMs)
  if (blank) return [`${IN_VIEWER}${blank}`]
  const at = () => guideNow(page)
  /** Until the page says something settled that is not `before` (a step's text says when it is entered and pressed). */
  const settled = async (done: (s: Awaited<ReturnType<typeof at>>) => boolean) => {
    const until = Date.now() + STEP_MS
    for (;;) {
      const s = await at()
      if (s.state === 'ng' || done(s)) return s
      if (Date.now() > until) return { ...s, state: 'ng', check: `${STEP_MS / 1000} 秒たっても進みません（${s.check}）` }
      await new Promise(r => setTimeout(r, 50))
    }
  }
  for (;;) {
    const open = await settled(s => s.state === 'ok')
    const wrong = (s: typeof open) => [`手順 ${open.count}「${open.title}」: ${s.check}${s.check.startsWith('台本') ? '。台本のボタンと文字は、画面に見えている文字で書きます（読み上げ用の名前 aria-label では見つかりません）' : ''}`]
    if (open.state === 'ng') return wrong(open)
    if (await pressedUnsaid(page)) return [NOT_SAID]
    const refused = framesRefused(page)
    if (refused.length > 0) return [`${IN_VIEWER}手順 ${open.count}「${open.title}」の画面が出ません（${refused.join('・')} の枠は開けません。srcdoc で入れます）`]
    await page.click('#next')
    const next = await settled(s => s.ended || s.count !== open.count)
    if (next.ended) {
      if (await pressedUnsaid(page)) return [NOT_SAID]
      // The last press may still let things out after what the script checks is on the screen.
      await page.waitForFunction(() => document.documentElement.dataset.acbDemoRunning !== 'true', undefined, { timeout: STEP_MS }).catch(() => {})
      notYet(JSON.parse(await page.evaluate(() => document.documentElement.dataset.acbDemoNotYet ?? '[]')) as string[][])
      // A screen called an op on none of the lists (the app and the server would refuse it): not a demo to show.
      const unknown = await page.evaluate(() => document.documentElement.dataset.acbDemoUnknownOps ?? '')
      // It read far more at once than the app holds in turn: there, part of the screen would stay empty.
      const busy = await page.evaluate(() => document.documentElement.dataset.acbDemoBusy === 'true')
      if (!unknown && busy) return ['画面が、一度に多く読みすぎて、一部を断られています。見えている分だけを読むように直してください（一覧は records.query の1回で、1件ごとの読みは開いた時に）']
      return unknown ? [`画面が、ACB に無い操作を呼んでいます（${unknown.split(' ').join('・')}）。使えるのは acb-kit reference screen の一覧の操作だけです。無い操作が要るなら、本体への提案（proposals/）を書きます`] : []
    }
    if (next.state === 'ng' && next.count === open.count) return wrong(next)
  }
}
