/** `acb-kit test-ui` on a company with no record yet, and `--no-demo`. Run by the kit's `test:ui`. */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The ACB-only sample (it has a demo script) with this code run once its list is read empty; what test-ui says of it. */
function withEmptyList(code: string): { status: number | null; said: string } {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-first-day-'))
  try {
    cpSync(join(KIT, 'sample-acb-only'), root, { recursive: true })
    const screen = join(root, 'sample-time-sheet@0.1.0', 'ui', 'index.js')
    const from = "  app.setAttribute('aria-busy', 'false')\n"
    const text = readFileSync(screen, 'utf8')
    expect(text).toContain(from)
    writeFileSync(screen, text.replace(from, `  if (answer.ok && answer.data.total === 0) { ${code}; return }\n${from}`))
    const r = spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), 'test-ui', join(root, 'sample-time-sheet@0.1.0'), '--no-demo'], { encoding: 'utf8', timeout: 80_000, env: { ...process.env, CI: '', FORCE_COLOR: '0' } })
    return { status: r.status, said: r.stdout + r.stderr }
  } finally { rmSync(root, { recursive: true, force: true }) }
}

for (const [what, code, says] of [
  ['真っ白な画面', "app.setAttribute('aria-busy', 'false'); app.replaceChildren()", '画面が真っ白です'],
  ['読み込み中のまま終わらない画面', "document.body.setAttribute('aria-busy', 'true'); app.setAttribute('aria-busy', 'false')", '「読み込み中」（aria-busy）のまま終わりません'],
  ['記録がある前提で落ちる画面', "app.setAttribute('aria-busy', 'false'); answer.data.records[0].title", '画面でエラーが出ました'],
] as const) {
  test(`記録がまだない会社での${what}は、記録のある見本では通っても落ちる`, () => {
    test.setTimeout(90_000)
    const r = withEmptyList(code)
    expect(r.status, r.said).toBe(1)
    expect(r.said).toContain(says)
    // Only the first-day test of a screen fails: however many other screen tests the kit has, they pass.
    const failed = r.said.split('\n').filter(l => l.includes('✘'))
    expect(failed.length, r.said).toBeGreaterThan(0)
    for (const line of failed) expect(line, r.said).toContain('記録がまだ1件もない会社の')
    expect(r.said).toMatch(new RegExp(`\\n\\s*${failed.length} failed\\n`))
  })
}

test('見出しとボタンだけの画面は「確かめてください」と出すだけで落とさない。--no-demo は台本を動かさず、そう言う', () => {
  test.setTimeout(90_000)
  const r = withEmptyList("app.setAttribute('aria-busy', 'false'); draw(app, el('h1', {}, '作業時間'), el('button', { type: 'button' }, '足す'))")
  expect(r.status, r.said).toBe(0)
  expect(r.said).toContain('確かめてください: 記録がまだない会社の タブ「作業時間」')
  expect(r.said).toContain('デモの台本は動かしません（--no-demo）')
  expect(r.said).not.toContain('[demo]')
  // Nor the specs of the run it was started from (this file among them): it would run itself without end.
  expect(r.said).not.toContain('[plugin]')
})

test('読み込み中を1秒見せてから出す画面は、待って通す。印のない「読み込んで…」のままなら「確かめてください」と出す', () => {
  test.setTimeout(90_000)
  const slow = withEmptyList("setTimeout(() => { app.setAttribute('aria-busy', 'false'); app.replaceChildren('案件はまだありません') }, 1500)")
  expect(slow.status, slow.said).toBe(0)
  expect(slow.said).not.toContain('確かめてください')
  const left = withEmptyList("app.setAttribute('aria-busy', 'false')")
  expect(left.status, left.said).toBe(0)
  expect(left.said).toContain('のままです。読み込みが終わっているか')
})
