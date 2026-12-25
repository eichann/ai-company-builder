/**
 * `acb-kit look` from the command to what it says, with an AI made up in its place on the PATH (`claude`, `codex`: answers what the
 * test tells it, and keeps what it was asked), and `test-ui` on a screen that shows nothing but an error. Run by the kit's `test:ui`.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const roots: string[] = []
test.afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

function copied(ais: { claude?: string; codex?: string }) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-look-test-'))
  roots.push(root)
  cpSync(join(KIT, 'sample-acb-only'), root, { recursive: true })
  const bin = join(root, 'bin')
  mkdirSync(bin)
  // Alone, not with what lies beside it: on a developer's Mac that is a real `codex`.
  for (const own of ['node', 'npx']) symlinkSync(join(dirname(process.execPath), own), join(bin, own))
  for (const [command, ai] of Object.entries(ais)) {
    writeFileSync(join(bin, command), `#!${process.execPath}
let asked = ''
process.stdin.on('data', d => { asked += d }).on('end', () => {
  require('fs').appendFileSync(${JSON.stringify(join(root, 'asked.jsonl'))}, JSON.stringify({ ai: ${JSON.stringify(command)}, args: process.argv.slice(2), cwd: process.cwd(), files: require('fs').readdirSync('.'), message: asked.startsWith('{') ? JSON.parse(asked).message : asked }) + '\\n')
  const answer = asked.includes('# 指摘') ? { real: [true] } : { findings: [{ kind: 'large', where: '合計の時間', fix: '大きくする' }] }
  ${ai}
})
`)
    chmodSync(join(bin, command), 0o755)
  }
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), ...args], {
      encoding: 'utf8', cwd: root,
      // Only the made-up AI is on the PATH: a real one is never asked by a test.
      env: { ...process.env, CI: '', CODEX_SANDBOX: '', CLAUDECODE: '', CODEX_THREAD_ID: '', ACB_KIT_LOOK_WITHOUT: '', PATH: [bin, '/usr/bin', '/bin'].join(delimiter), ...env },
    })
    return { status: r.status, said: r.stdout + r.stderr }
  }
  return { root, run, asked: () => (existsSync(join(root, 'asked.jsonl')) ? readFileSync(join(root, 'asked.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []) }
}
const CLAUDE = "console.log(JSON.stringify({ type: 'result', is_error: false, structured_output: answer }))"
const CODEX = "console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(answer) } }))"
const PLUGIN = 'sample-time-sheet@0.1.0'

test('look は画面の絵と基準だけを、道具も設定もない AI に渡し、指摘を言って、止めない。同じ画面は2回聞かない', () => {
  test.setTimeout(120_000)
  const d = copied({ claude: CLAUDE })
  const first = d.run(['look', PLUGIN])
  expect(first.said).toContain('一番大事な値が、大きく出ていない。合計の時間 → 大きくする')
  expect(first.said).toContain('あと 2 回まで')
  expect(first.status).toBe(0)
  const asked = d.asked()
  expect(asked).toHaveLength(2)
  for (const a of asked) {
    expect(a.files).toEqual([])
    expect(a.args.join(' ')).toMatch(/--tools {2}--strict-mcp-config --setting-sources {2}/)
    expect(a.message.content.map((c: { type: string }) => c.type)).toEqual(['image', 'text'])
    expect(JSON.stringify(a.message.content[1])).not.toContain('sample-time-sheet')
  }
  const again = d.run(['look', PLUGIN])
  expect(again.said).toContain('前に見た時と同じ画面です')
  expect(d.asked()).toHaveLength(2)
})

test('Codex の中から動かせば Codex が見る。渡すのは絵と文だけで、道具は切ってある', () => {
  test.setTimeout(120_000)
  const d = copied({ claude: CLAUDE, codex: CODEX })
  const r = d.run(['look', PLUGIN], { CODEX_THREAD_ID: 'x' })
  expect(r.said).toMatch(/^・ 画面の絵を Codex に渡します。見本に本物の人名/m)
  expect(r.said).toContain('一番大事な値が、大きく出ていない。合計の時間 → 大きくする')
  const asked = d.asked()
  expect(asked.map(a => a.ai)).toEqual(['codex', 'codex'])
  for (const a of asked) {
    expect(a.files).toEqual([])
    expect(a.args).toEqual(expect.arrayContaining(['--ephemeral', '--ignore-user-config', '--ignore-rules', 'read-only', '-i', 'features.shell_tool=false', 'features.view_image=false', 'web_search="disabled"']))
  }
})

test('Codex が使えない時・Codex の囲いの中で動かない時は、止まらずに Claude Code が見て、そう言う', () => {
  test.setTimeout(120_000)
  const d = copied({ claude: CLAUDE, codex: "console.error('Operation not permitted'); process.exit(1)" })
  const r = d.run(['look', PLUGIN], { CODEX_THREAD_ID: 'x', CODEX_SANDBOX: 'seatbelt' })
  expect(r.status).toBe(0)
  expect(r.said).toMatch(/^・ Codex は使えませんでした（.*Operation not permitted）。画面の絵を Claude Code に渡します/m)
  expect(r.said).toContain('一番大事な値が、大きく出ていない')
  expect(r.said).not.toContain('確かめていません')
  expect(d.asked().map(a => a.ai)).toEqual(['codex', 'claude', 'claude'])
})

test('AI が無い・失敗する・CI・本物らしい宛先のある見本では、「確かめていません」と理由を言って進む', () => {
  test.setTimeout(120_000)
  expect(copied({}).run(['look', PLUGIN])).toMatchObject({ status: 0, said: expect.stringMatching(/確かめていません（Claude Code か Codex が、この PC に使える形で見つかりません）/) })
  const failing = copied({ claude: 'process.exit(3)', codex: 'process.exit(4)' })
  expect(failing.run(['look', PLUGIN])).toMatchObject({ status: 0, said: expect.stringMatching(/確かめていません（.*終了コード 3.*終了コード 4/) })
  expect(failing.run(['look', PLUGIN], { CODEX_SANDBOX: 'seatbelt' })).toMatchObject({ status: 0, said: expect.stringMatching(/確かめていません（.*終了コード 4[\s\S]*囲いの外で動かす許可/) })
  const d = copied({ claude: CLAUDE })
  expect(d.run(['look', PLUGIN], { CI: 'true' })).toMatchObject({ status: 0, said: expect.stringContaining('CI では AI を使いません') })
  expect(d.run(['look', PLUGIN], { ACB_KIT_LOOK_WITHOUT: 'claude' })).toMatchObject({ status: 0, said: expect.stringContaining('Codex が、この PC に使える形で見つかりません') })
  // Written in the screen's own program, not in the sample: what counts is what the picture shows.
  const screen = join(d.root, PLUGIN, 'ui', 'index.js')
  // The thin example in an empty field is in the picture too.
  writeFileSync(screen, readFileSync(screen, 'utf8').replace("}, '作業時間')", "}, '作業時間', el('input', { placeholder: 'hanako@real-company.co.jp' }))"))
  expect(d.run(['look', PLUGIN])).toMatchObject({ status: 0, said: expect.stringContaining('AI に渡しませんでした') })
  expect(d.asked()).toHaveLength(0)
})

test('export-demo は書き出した後に1回見て、try（直している間）は見ずに、まだ確かめていないと言う', () => {
  test.setTimeout(120_000)
  const d = copied({ claude: CLAUDE })
  const tried = d.run(['try', PLUGIN])
  expect(tried).toMatchObject({ status: 0, said: expect.stringContaining('見た目はまだ確かめていません') })
  expect(d.asked()).toHaveLength(0)
  const written = d.run(['export-demo', PLUGIN, '--no-play', '--out', 'x.html'])
  expect(written).toMatchObject({ status: 0, said: expect.stringMatching(/デモを書き出しました[\s\S]*! 見た目: /) })
  expect(d.asked()).toHaveLength(2)
})

test('エラーの文だけの画面は、画面の中で受け止めたエラーでも test-ui が落とす', () => {
  test.setTimeout(120_000)
  const d = copied({})
  const screen = join(d.root, PLUGIN, 'ui', 'index.js')
  const from = "  app.setAttribute('aria-busy', 'false')\n"
  const text = readFileSync(screen, 'utf8')
  expect(text).toContain(from)
  // The screen's own mistake, caught and drawn as its sample does; nothing is on the console.
  writeFileSync(screen, text.replace(from, `${from}  draw(app, el('h1', {}, '作業時間'), el('p', { class: 'acb-error' }, 'うまくいきませんでした')); return\n`))
  const r = d.run(['test-ui', PLUGIN, '--no-demo'])
  expect(r.status, r.said).toBe(1)
  expect(r.said).toContain('画面にエラーの文しか出ていません')
})
