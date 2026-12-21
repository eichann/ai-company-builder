/**
 * `acb-kit export-demo` plays the script before it writes the file, and the sample's 「きょう」 reaches the screens
 * (preview and demo). Run by the kit's `test:ui`.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, watch } from '../fixtures'
import { loadPlugin } from '../../src/load'
import { startPreviewServer } from '../../src/preview-server'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const roots: string[] = []
test.afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** The ACB-only sample (版のフォルダ, 見本データ, 台本) copied, to be changed. */
function copied() {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-played-'))
  roots.push(root)
  cpSync(join(KIT, 'sample-acb-only'), root, { recursive: true })
  const change = (file: string, edit: (text: string) => string) => {
    const before = readFileSync(join(root, file), 'utf8')
    const after = edit(before)
    expect(after, `${file} が変わっていません`).not.toBe(before)
    writeFileSync(join(root, file), after)
  }
  const out = join(root, 'out.html')
  const exportDemo = (args: string[] = [], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), 'export-demo', join(root, 'sample-time-sheet@0.1.0'), '--out', out, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })
    return { status: r.status, said: r.stdout + r.stderr, written: existsSync(out) }
  }
  return { root, change, exportDemo }
}

test('台本のボタンが画面に無ければ、手順とボタンを言って書き出さない（--no-play なら、通していないと言って書き出す）', () => {
  test.setTimeout(90_000)
  const d = copied()
  d.change('demo/script.yaml', t => t.replace('button: 確かめに入る', 'button: 確かめを始める').replace('title: 次の段へ', 'title: おしまい'))
  // The step is titled as the demo's last page is: it is still a step, not the end.
  const r = d.exportDemo()
  expect(r.said).toMatch(/手順 2 \/ 2「おしまい」: 台本のボタン［確かめを始める］が画面にありません/)
  expect(r).toMatchObject({ status: 1, written: false })
  const unplayed = d.exportDemo(['--no-play'])
  expect(unplayed.said).toContain('台本は通していません')
  expect(unplayed).toMatchObject({ status: 0, written: true })
})

test('台本の文字が画面に無ければ、手順と文字を言って書き出さない', () => {
  test.setTimeout(60_000)
  const d = copied()
  d.change('demo/script.yaml', t => t.replace('作業 9.5 時間', '作業 99 時間'))
  const r = d.exportDemo()
  expect(r.said).toMatch(/手順 1 \/ 2「案件ごとの合計」: .*「作業 99 時間」 が見えません/)
  expect(r).toMatchObject({ status: 1, written: false })
})

test('ブラウザが無ければ、通したことにせず、入れ方を言って書き出さない', () => {
  test.setTimeout(60_000)
  const d = copied()
  const r = d.exportDemo([], { PLAYWRIGHT_BROWSERS_PATH: join(d.root, 'no-browsers') })
  expect(r.said).toContain('npx playwright install chromium')
  expect(r.said).not.toContain('一度通しました')
  expect(r).toMatchObject({ status: 1, written: false })
})

test('見本の会社の「きょう」が、下見の画面にもデモの画面にも渡る', async ({ page }) => {
  test.setTimeout(90_000)
  const d = copied()
  d.change('sample-time-sheet.sample.json', t => t.replace('{', '{ "today": "2025-03-10",'))
  d.change('sample-time-sheet@0.1.0/ui/index.html', t => t.replace('<main', '<p id="day"></p><main'))
  d.change('sample-time-sheet@0.1.0/ui/index.js', t => `addEventListener('load', () => { const d = new Date(); document.getElementById('day').textContent = 'きょうは ' + [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('/') })\n${t}`)
  d.change('demo/script.yaml', t => t.replace('shows: [', 'shows: [きょうは 2025/3/10, '))
  const server = await startPreviewServer(loadPlugin(join(d.root, 'sample-time-sheet@0.1.0'), join(d.root, 'sample-time-sheet.sample.json')))
  try {
    const kit = await watch(page, server)
    const frame = await kit.open('作業時間')
    await expect(frame.getByText('きょうは 2025/3/10')).toBeVisible()
    await expect(frame.getByText('みほん物流 配車の割り振り')).toBeVisible()
    expect(kit.problems()).toEqual([])
  } finally { await server.close() }
  const r = d.exportDemo()
  expect(r.said).toContain('台本を最初から最後まで一度通しました')
  expect(r).toMatchObject({ status: 0, written: true })
})
