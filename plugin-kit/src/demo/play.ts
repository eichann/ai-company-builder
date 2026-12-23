/**
 * The demo's script played once in Chromium, as `export-demo` writes the file: ［次へ］ from the first step to the last.
 * A button or a text the script names and the screens do not have is told here, not in front of a client.
 */
import { chromium, type Browser } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const STEP_MS = 30_000

/** What does not match, in the FDE's words; none when the script reaches its end. */
export async function playDemo(html: string): Promise<string[]> {
  let browser: Browser
  try { browser = await chromium.launch() } catch (err) {
    return [`台本を通すブラウザを開けません（${String(err instanceof Error ? err.message : err).split('\n')[0]}）。plugin-kit のフォルダで npx playwright install chromium をしてからもう一度。確かめずに書き出すなら --no-play`]
  }
  const home = mkdtempSync(join(tmpdir(), 'acb-kit-play-'))
  try {
    const file = join(home, 'demo.html')
    writeFileSync(file, html)
    const page = await browser.newPage()
    await page.goto(pathToFileURL(file).href)
    // The end is player.ts `finish`'s own words (a step may be titled anything, 「おしまい」 included).
    // No named function in here: tsx marks names with a helper the page does not have.
    const at = () => page.evaluate(() => {
      const [count, title, check] = ['step-count', 'step-title', 'check'].map(id => document.getElementById(id)?.textContent ?? '')
      return { count, title, check, state: document.getElementById('check')?.dataset.state, ended: check === 'デモはここまでです' }
    })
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
      const wrong = (s: typeof open) => [`手順 ${open.count}「${open.title}」: ${s.check}。台本のボタンと文字は、画面に見えている文字で書きます（読み上げ用の名前 aria-label では見つかりません）`]
      if (open.state === 'ng') return wrong(open)
      await page.click('#next')
      const next = await settled(s => s.ended || s.count !== open.count)
      if (next.ended) {
        // A screen called an op on none of the lists (the app and the server would refuse it): not a demo to show.
        const unknown = await page.evaluate(() => document.documentElement.dataset.acbDemoUnknownOps ?? '')
        // It read far more at once than the app holds in turn: there, part of the screen would stay empty.
        const busy = await page.evaluate(() => document.documentElement.dataset.acbDemoBusy === 'true')
        if (!unknown && busy) return ['画面が、一度に多く読みすぎて、一部を断られています。見えている分だけを読むように直してください（一覧は records.query の1回で、1件ごとの読みは開いた時に）']
        return unknown ? [`画面が、ACB に無い操作を呼んでいます（${unknown.split(' ').join('・')}）。使えるのは acb-kit reference screen の一覧の操作だけです。無い操作が要るなら、本体への提案（proposals/）を書きます`] : []
      }
      if (next.state === 'ng' && next.count === open.count) return wrong(next)
    }
  } finally {
    await browser.close()
    rmSync(home, { recursive: true, force: true })
  }
}
