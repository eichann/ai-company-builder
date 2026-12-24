/**
 * `acb-kit export-demo`: one HTML file a client opens without ACB. What may go into it (only the sample set, no
 * real-looking contact the sample does not hold), what the script must say, and what the file itself promises
 * (no outside address to load, the policy that refuses the network). Played in Chromium by ui-test/demo.spec.ts.
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { checkFolder } from '../src/checker'
import { DemoRefused, buildDemo, demoMark, demoScriptFor } from '../src/demo/export'
import { dataSourceProblem, strayContacts } from '../src/demo/guard'
import { existsSync } from 'node:fs'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const tmp = () => { const r = mkdtempSync(join(tmpdir(), 'acb-kit-demo-')); roots.push(r); return r }
const SCRIPT = demoScriptFor(SAMPLE_DIR, existsSync)!

/** The sample's demo (script, AI outputs, data) copied, with `edit` applied to one file of the copy. */
function variant(file: 'script.yaml' | 'ai/reflect-meeting.json' | 'data', change: (text: string) => string, dataName = 'sample-corporate-sales.sample.json') {
  const root = tmp()
  cpSync(join(SCRIPT, '..'), join(root, 'demo'), { recursive: true })
  const data = join(root, dataName)
  copyFileSync(SAMPLE_DATA, data)
  const target = file === 'data' ? data : join(root, 'demo', file)
  const before = readFileSync(target, 'utf8')
  const after = change(before)
  if (file !== 'data' || after !== before) writeFileSync(target, after)
  return { dir: SAMPLE_DIR, data, script: join(root, 'demo', 'script.yaml') }
}
async function refusal(opts: { dir: string; data: string; script: string }): Promise<string[]> {
  try { await buildDemo(opts); return [] } catch (err) { if (err instanceof DemoRefused) return err.problems; throw err }
}

test('見本の法人営業の台本から、1枚の HTML のデモが書き出せる', async () => {
  const html = await buildDemo({ dir: SAMPLE_DIR, data: SAMPLE_DATA, script: SCRIPT })
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /見本の法人営業 — 打ち合わせから次の一手まで/)
})

test('版が同じでも、包み・台本のどちらかを直したデモは、指紋で見分けられる（包みの指紋は check と同じ）', async () => {
  const first = demoMark(await buildDemo({ dir: SAMPLE_DIR, data: SAMPLE_DATA, script: SCRIPT }))!
  assert.equal(first.package, checkFolder(SAMPLE_DIR).fingerprint)
  assert.deepEqual(demoMark(await buildDemo({ dir: SAMPLE_DIR, data: SAMPLE_DATA, script: SCRIPT })), first)
  const script = demoMark(await buildDemo(variant('script.yaml', t => t.replace(/title: .+/, 'title: 直した台本'))))!
  assert.deepEqual([script.plugin, script.package], [first.plugin, first.package])
  assert.notEqual(script.demo, first.demo)
  const root = tmp()
  const dir = join(root, SAMPLE_DIR.split(/[\\/]/).pop()!)
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const page = join(dir, /entry:\s*(ui\/[\w./-]+\.html)/.exec(readFileSync(join(dir, 'plugin.yaml'), 'utf8'))![1])
  writeFileSync(page, `${readFileSync(page, 'utf8')}<!-- 直した -->`)
  const screen = demoMark(await buildDemo({ dir, data: SAMPLE_DATA, script: SCRIPT }))!
  assert.equal(screen.plugin, first.plugin)
  assert.notEqual(screen.package, first.package)
  assert.notEqual(screen.demo, first.demo)
})

test('書き出したデモは外のものを何も読み込まず、ネットワークを断る決まりを持つ', async () => {
  const html = await buildDemo({ dir: SAMPLE_DIR, data: SAMPLE_DATA, script: SCRIPT })
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? ''
  assert.match(csp, /^default-src 'none'; script-src 'sha256-/)
  assert.doesNotMatch(csp, /unsafe-inline'[^;]*;?\s*$|script-src[^;]*unsafe/)
  assert.doesNotMatch(csp, /connect-src|https?:|\*/)
  // No address the page or a screen would load from: every file is inside (the page's markup, and each screen's).
  // The app's script is code, not markup: its strings are not loads (and the policy above refuses any load anyway).
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
  assert.doesNotMatch(markup, /\b(?:src|href)\s*=\s*["'](?!data:)[^"']+["']/)
  const data = JSON.parse(/<script type="application\/json" id="acb-demo-data">([\s\S]*?)<\/script>/.exec(html)![1].replace(/\\u003c/g, '<'))
  for (const frame of Object.values(data.frames) as string[]) {
    const frameMarkup = frame.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    assert.doesNotMatch(frameMarkup, /\b(?:src|href)\s*=\s*["'](?!data:)[^"']+["']/)
  }
})

test('画面のスクリプトに $\' や $& があっても、後回しのスクリプトは書いたとおりに入り、決まりのハッシュと合う', async () => {
  const dir = join(tmp(), 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  // Minified bundles carry these: in a string replacement they mean "the text after / the match".
  const line = "window.__acbDollar = ['$\\'', '$&', '$`', '$$'].join('|')\n"
  writeFileSync(join(dir, 'ui', 'index.js'), `${readFileSync(join(dir, 'ui', 'index.js'), 'utf8')}${line}`)
  const page = join(dir, 'ui', 'index.html')
  writeFileSync(page, readFileSync(page, 'utf8').replace('<script src="./index.js">', '<script defer src="./index.js">'))
  const html = await buildDemo({ dir, data: SAMPLE_DATA, script: SCRIPT })
  const data = JSON.parse(/<script type="application\/json" id="acb-demo-data">([\s\S]*?)<\/script>/.exec(html)![1])
  const frame: string = data.frames['ui/index.html']
  const body = readFileSync(join(dir, 'ui', 'index.js'), 'utf8')
  assert.ok(frame.includes(`>${body}</script></body>`), 'the deferred script is inlined as written, before </body>')
  const hash = `'sha256-${createHash('sha256').update(body).digest('base64')}'`
  assert.ok((/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? '').includes(hash), 'the policy allows that very script')
})

test('見本データ（*.sample.json）でないものからはデモを書き出さない', async () => {
  assert.equal(dataSourceProblem('sample/sample-corporate-sales.sample.json'), null)
  assert.equal(dataSourceProblem('sample/sample-corporate-sales@0.1.0.sample.json'), null)
  const problems = await refusal(variant('data', t => t, 'company-export.json'))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /見本データ（<id>\.sample\.json）しか使えません/)
})

test('見本にない本物らしいメールアドレスが台本や AI の出力（記録）にあれば書き出さない', async () => {
  const problems = await refusal(variant('ai/reflect-meeting.json', t => t.replace('会議の要約から:', '会議の要約から（yamada@hontou-no-kaisha-xyz.co.jp さんより）:')))
  assert.deepEqual(problems, ['ai/reflect-meeting.json: 見本にないメールアドレス「yamada@hontou-no-kaisha-xyz.co.jp」（作りものには example.com などの例示用のドメインを使ってください）'])
  // An example domain is never a real address.
  assert.deepEqual(await refusal(variant('ai/reflect-meeting.json', t => t.replace('会議の要約から:', '会議の要約から（yamada@mihon-shoji.example）:'))), [])
})

test('見本にない電話番号が台本にあれば書き出さず、見本にある番号なら書き出す', async () => {
  const problems = await refusal(variant('script.yaml', t => t.replace('を押します。', 'を押します（先方 03-5555-0123）。')))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /^台本: 見本にない電話番号「03-5555-0123」/)
  assert.deepEqual(strayContacts('{"phone":"03-5555-0123"}', [{ where: '台本', text: '先方 03 5555 0123 / 03-5555-0123 / +81-3-5555-0123' }]), [])
  assert.deepEqual(strayContacts('', [{ where: '台本', text: '090-1234-5678 と 09012345678 と +81 90 1234 5678' }]).length, 3)
  // Versions, dates, ids and amounts are not phone numbers.
  assert.deepEqual(strayContacts('', [{ where: 'ui', text: 'sample@0.1.0 2026-12-20 deal-000001 1200000 #0a0b0c' }]), [])
  // A version's files and retina pictures are not mail addresses; a real-looking one still is, file-like parts or not.
  assert.deepEqual(strayContacts('', [{ where: 'ui', text: 'sales-closing@0.1.0.demo.html sales-closing@0.1.0.sample.json react@18.2.0.min.js icon@2x.png' }]), [])
  assert.equal(strayContacts('', [{ where: 'ui', text: 'sato@minato.co.jp jane.md@company.com contact@company.md a.css@company.com x@2x.com y@1.2.company.com' }]).length, 6)
})

test('台本は別のプラグインの台本・ない画面・ない人・どれか分からない画面を断る', async () => {
  const problems = await refusal(variant('script.yaml', t => t
    .replace('plugin: sample-corporate-sales', 'plugin: other-plugin')
    .replace('as: u-tamura', 'as: u-nobody')
    .replace('screen: タブ「案件」\n    shows', 'screen: ない画面\n    shows')
    .replace('screen: みほん商事 新規導入', 'screen: みほん商事')))
  assert.ok(problems.some(p => /plugin「other-plugin」は、このプラグイン/.test(p)), problems.join('\n'))
  assert.ok(problems.some(p => /as「u-nobody」は見本データの people にいません/.test(p)), problems.join('\n'))
  assert.ok(problems.some(p => /画面「ない画面」がありません/.test(p)), problems.join('\n'))
  assert.ok(problems.some(p => /画面「みほん商事」に当たる画面が 2 つあります/.test(p)), problems.join('\n'))
})

test('AI の出力（記録）は、どこで記録したかと、見本にある記録・AI ができる操作を求める', async () => {
  const noSource = await refusal(variant('ai/reflect-meeting.json', t => t.replace('"recorded": { "from": "手書き", "on": "2026-12-20" },', '')))
  assert.match(noSource.join('\n'), /recorded に \{ from: "preview --real" か "手書き"/)
  const notAi = await refusal(variant('ai/reflect-meeting.json', t => t.replace('"finish_after_meeting"', '"win"')))
  assert.match(notAi.join('\n'), /操作「win」は AI ができる操作ではありません/)
  const unknown = await refusal(variant('ai/reflect-meeting.json', t => t.replace('"deal-000001"', '"deal-999999"')))
  assert.match(unknown.join('\n'), /記録「deal-999999」は見本データにありません/)
})

test('デモの画面が、ACB に無い操作を呼ぶか、一度に多く呼びすぎて断られると、デモのページに伝わる（書き出しの試しが止める）', async () => {
  const { FRAME_HELPER } = await import('../src/demo/export')
  const told: unknown[] = []
  const window: Record<string, unknown> = { addEventListener: () => {} }
  const vm = await import('node:vm')
  vm.runInNewContext(FRAME_HELPER, { window, parent: { postMessage: (m: unknown) => told.push(m) }, document: { addEventListener: () => {} }, Object, String, Promise })
  // The bridge script sets window.acb as it does in the screen; its answers are the app's.
  window.acb = { call: async (op: string) => (op === 'records.get' ? { ok: true, data: {} } : { ok: false, error: { code: op === 'records.act' ? 'PLUGIN_BRIDGE_REFUSED' : op === 'records.trail' || op === 'consult.open' ? 'BUSY' : 'UNKNOWN_OP', message: '' } }) }
  const acb = window.acb as { call: (op: string, args?: unknown) => Promise<unknown> }
  await acb.call('records.get')
  await acb.call('records.act')
  await acb.call('records.history', { recordId: 'x' })
  // Read more at once than the app holds in turn; `consult.open` pressed twice in a row is the person's, not the screen's.
  await acb.call('records.trail')
  await acb.call('consult.open')
  assert.deepEqual(JSON.parse(JSON.stringify(told)), [{ type: 'acb-demo-frame', kind: 'unknown-op', op: 'records.history' }, { type: 'acb-demo-frame', kind: 'busy' }])
})

test('台本の形の版（script:）が、このキットの読めない版なら、読み替えずに断る', async () => {
  for (const [form, ok] of [['1', true], ['2', false]] as const) {
    const opts = variant('script.yaml', t => `script: ${form}\n${t}`)
    try { await buildDemo(opts); assert.ok(ok, form) } catch (err) {
      assert.ok(err instanceof DemoRefused)
      assert.ok(!ok, `${form}: ${err.problems.join('\n')}`)
      assert.match(err.problems.join('\n'), /台本の形（script: 2）/)
    }
  }
})

test('ACB にまだ無い操作を演じる台本（world:）は書き出さない（デモは ACB にある操作だけで作る）', async () => {
  const problems = await refusal(variant('script.yaml', t => `${t}\nworld: world.json\n`))
  assert.match(problems.join('\n'), /台本の world（ACB にまだ無い操作を演じる物）は使えません/)
})

test('手順の時刻・ACB の場所・道・書く物と、相談の答えの記録は、読める形だけを受け取る', async () => {
  const problems = await refusal(variant('script.yaml', t => t
    .replace('  - title: 会議が終わる\n', '  - title: 会議が終わる\n    at: 12/21 15:20\n    app: settings\n    go: []\n')
    .replace('    press: { button: 決める }', '    press: { fill: {} }')
    .replace('steps:\n', 'consult:\n  - q: 次は何をする？\n    a: 見積もりを送ります\n    about: deal-999999\n    also: 次\nsteps:\n')))
  const all = problems.join('\n')
  assert.match(all, /at は 2026-12-21T15:20 の形/)
  assert.match(all, /app は tasks か inbox/)
  assert.match(all, /go は押すボタンの文字の並び/)
  assert.match(all, /press は \{ button: ボタンの文字/)
  assert.match(all, /about の記録「deal-999999」は見本データにありません/)
  assert.match(all, /also は言葉の並び/)
})
