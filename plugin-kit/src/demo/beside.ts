/**
 * `acb-kit beside <demo.html> <model.html> --out <folder>`: two one-file demos played side by side, step by step, at
 * the same window size, as pictures with one page to look through them. It judges nothing: whether the new demo looks
 * worse than the model (an earlier demo the owner approved) is for the FDE's eyes, before anyone else sees it.
 */
import { chromium, type Browser, type Page } from '@playwright/test'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const STEP_MS = 30_000
const MAX_STEPS = 60
export const BESIDE_SIZE = { width: 1600, height: 950 }

interface Shot { file: string; title: string; check: string; settled: boolean }
export interface BesideResult { rows: Array<{ a?: Shot; b?: Shot }>; index: string; problems: string[] }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** Each step of one demo once it has settled, then ［次へ］, to the end; a step that does not settle or fails ends the walk. */
async function walk(page: Page, file: string, out: string, prefix: string): Promise<{ shots: Shot[]; problem?: string }> {
  await page.goto(pathToFileURL(file).href)
  const at = () => page.evaluate(() => {
    const [count, title, check] = ['step-count', 'step-title', 'check'].map(id => document.getElementById(id)?.textContent ?? '')
    return { count, title, check, state: document.getElementById('check')?.dataset.state, ended: check === 'デモはここまでです' }
  })
  /** The step after `before` once it says ok or ng (or the end); null when it never does. */
  const settled = async (before: string | null) => {
    const until = Date.now() + STEP_MS
    for (;;) {
      const s = await at()
      if (s.ended || ((s.state === 'ok' || s.state === 'ng') && s.count !== before)) return s
      if (Date.now() > until) return { ...s, timedOut: true as const }
      await new Promise(r => setTimeout(r, 100))
    }
  }
  const shots: Shot[] = []
  let before: string | null = null
  for (let i = 1; i <= MAX_STEPS; i++) {
    const s = await settled(before)
    const timedOut = 'timedOut' in s
    // What a press started (a consult's answer, a run's events) is pictured once it has come in.
    if (!timedOut) await page.waitForTimeout(1500)
    const name = `${prefix}-${String(i).padStart(2, '0')}.png`
    await page.screenshot({ path: join(out, name) })
    const ok = !timedOut && s.state !== 'ng'
    shots.push({ file: name, title: `${s.count} ${s.title}`.trim(), check: s.check, settled: ok })
    if (timedOut) return { shots, problem: `手順 ${s.count}「${s.title}」が ${STEP_MS / 1000} 秒たっても整いません（${s.check}）` }
    if (s.state === 'ng') return { shots, problem: `手順 ${s.count}「${s.title}」で止まりました（${s.check}）` }
    if (s.ended) break
    before = s.count
    await page.locator('#next').click()
  }
  return { shots }
}

export async function besideDemos(a: string, b: string, out: string): Promise<BesideResult> {
  mkdirSync(out, { recursive: true })
  // Pictures of an earlier, longer run would sit under this one's page.
  for (const f of readdirSync(out)) if (/^[ab]-\d+\.png$/.test(f)) rmSync(join(out, f))
  let browser: Browser
  try { browser = await chromium.launch() } catch (err) {
    throw new Error(`写真を撮るブラウザを開けません（${String(err instanceof Error ? err.message : err).split('\n')[0]}）。plugin-kit のフォルダで npx playwright install chromium をしてからもう一度`)
  }
  try {
    const shoot = async (file: string, prefix: string) => {
      const page = await browser.newPage({ viewport: BESIDE_SIZE })
      try { return await walk(page, resolve(file), out, prefix) } finally { await page.close() }
    }
    const l = await shoot(a, 'a')
    const r = await shoot(b, 'b')
    const [left, right] = [l.shots, r.shots]
    const problems = [l.problem && `左（${basename(a)}）: ${l.problem}`, r.problem && `右（${basename(b)}）: ${r.problem}`].filter((p): p is string => !!p)
    const rows = Array.from({ length: Math.max(left.length, right.length) }, (_, i) => ({ a: left[i], b: right[i] }))
    const cell = (s: Shot | undefined) => s
      ? `<figure><figcaption>${esc(s.title)}${s.settled ? '' : '（止まりました）'}<br><small>${esc(s.check)}</small></figcaption><a href="${s.file}"><img src="${s.file}" alt="${esc(s.title)}"></a></figure>`
      : '<figure><figcaption>（この手順はありません）</figcaption></figure>'
    const index = join(out, 'index.html')
    writeFileSync(index, `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>デモの見比べ</title>
<style>*{box-sizing:border-box}body{font:15px/1.6 system-ui,sans-serif;margin:24px;color:#222;background:#f4f3ef}.row{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:0 0 28px}figure{margin:0}figcaption{font-weight:600}small{font-weight:400;color:#666}img{display:block;width:100%;border:1px solid #ccc;background:#fff}</style></head><body>
<h1>デモの見比べ</h1><p>左：${esc(basename(a))}　右：${esc(basename(b))}。どちらも ${BESIDE_SIZE.width}×${BESIDE_SIZE.height} の窓で、手順ごとに［次へ］の前の様子です。手順は番号で並べています（片方に手順が1つ多いと、その後がずれます）。良し悪しは判定していません。見劣りする所を目で挙げてください。</p>
${problems.map(p => `<p><strong>${esc(p)}</strong></p>`).join('')}
${rows.map(r => `<div class="row">${cell(r.a)}${cell(r.b)}</div>`).join('\n')}
</body></html>
`)
    return { rows, index, problems }
  } finally {
    await browser.close()
  }
}
