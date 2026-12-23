/**
 * The demo's AI runs (`runs:` and `consult:` in demo/script.yaml, src/demo/run-script.ts): what the FDE writes is
 * checked against the run-event contract before anything is exported — every event, every way through the answers,
 * only what a script may write, only AI actions, a sheet for every send, sample data only. The sample
 * 番組づくり（見本） is the example that passes; each test breaks one copy of it once.
 */
import { strict as assert } from 'node:assert'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { DemoRefused, buildDemo, demoScriptFor } from '../src/demo/export'

const KIT = resolve(import.meta.dirname, '..')
const DIR = join(KIT, 'sample-show', 'sample-show-making@0.1.0')
const DATA = join(KIT, 'sample-show', 'sample-show-making.sample.json')
const SCRIPT = demoScriptFor(DIR, existsSync)!

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** The sample's demo folder copied, with one file changed. */
function variant(file: string, change: (text: string) => string) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-run-demo-'))
  roots.push(root)
  cpSync(join(SCRIPT, '..'), join(root, 'demo'), { recursive: true })
  const target = join(root, 'demo', file)
  const before = readFileSync(target, 'utf8')
  const changed = change(before)
  assert.notEqual(changed, before, `the change to ${file} must change something`)
  writeFileSync(target, changed)
  return { dir: DIR, data: DATA, script: join(root, 'demo', 'script.yaml') }
}
async function problems(opts: { dir: string; data: string; script: string }): Promise<string[]> {
  try { await buildDemo(opts); return [] } catch (err) { if (err instanceof DemoRefused) return err.problems; throw err }
}
const has = (list: string[], re: RegExp) => assert.ok(list.some(p => re.test(p)), `expected ${re} in:\n${list.join('\n')}`)

test('番組づくり（見本）の台本から、AI の実行と横の相談を再生する1枚の HTML が書き出せる', async () => {
  const html = await buildDemo({ dir: DIR, data: DATA, script: SCRIPT })
  const data = JSON.parse(/<script type="application\/json" id="acb-demo-data">([\s\S]*?)<\/script>/.exec(html)![1].replace(/\\u003c/g, '<'))
  assert.deepEqual(data.runs.map((r: { step: string }) => r.step), ['topic_pick', 'expert_ask', 'prep', 'script_write'])
  assert.equal(data.consult.length, 3)
  // The page is the real app (its own chat and mail card), not a page of the kit's: no stand-in sheet or chat markup.
  assert.doesNotMatch(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''), /sheet-wrap|consult-log/)
  assert.match(html, /default-src 'none'/)
})

test('台本に書けない出来事（見る人の操作や本体の出す物）と、まだ無い種類は断る', async () => {
  has(await problems(variant('runs/prep.yaml', t => t.replace('  - run_done: 準備ができました。④ 台本に進みます', '  - answered: 勝手に答える'))), /「answered」は台本には書けません/)
  has(await problems(variant('runs/prep.yaml', t => t.replace('  - run_done: 準備ができました。④ 台本に進みます', '  - wait_for_reply: 返信を待つ'))), /「wait_for_reply」は、まだ無い出来事の種類です/)
})

test('送る確かめには本体の窓の中身（sheet）が要り、枝は答えられる物だけ', async () => {
  has(await problems(variant('runs/script.yaml', t => t.replace(/    sheet:\n(      .*\n)+?(?=    then:)/, ''))), /confirm には、本体の確かめの窓に出す sheet を書きます/)
  has(await problems(variant('runs/script.yaml', t => t.replace('      discarded:', '      approved:'))), /then の「approved」はこの確かめの結果/)
  has(await problems(variant('runs/topic.yaml', t => t.replace('      t3:', '      t9:'))), /then の「t9」はこの問いの選ぶもの/)
})

test('台本の中身で出来事の種類や待ちの番号は変えられない（種類は行の頭の言葉、番号はデモが付ける）', async () => {
  const opts = variant('runs/prep.yaml', t => t.replace('  - run_done: 準備ができました。④ 台本に進みます', '  - milestone: { text: 区切り, kind: confirmed, waitId: w9, outcome: sent }\n  - run_done: 準備ができました。④ 台本に進みます'))
  const html = await buildDemo(opts)
  const data = JSON.parse(/<script type="application\/json" id="acb-demo-data">([\s\S]*?)<\/script>/.exec(html)![1].replace(/\\u003c/g, '<'))
  const prep = data.runs.find((r: { step: string }) => r.step === 'prep')
  const kinds = prep.items.filter((i: { event?: unknown }) => i.event).map((i: { event: { kind: string } }) => i.event.kind)
  assert.ok(kinds.includes('milestone') && !kinds.includes('confirmed'), kinds.join(','))
  assert.ok(!JSON.stringify(prep).includes('w9'))
})

test('AI が記録を変える act は、AI ができる宣言した操作だけ', async () => {
  has(await problems(variant('runs/prep.yaml', t => t.replace('action: finish_prep, args: { studio: 第2スタジオ }', 'action: back_to_topic'))), /AI ができる操作ではありません/)
  has(await problems(variant('runs/prep.yaml', t => t.replace('action: finish_prep', 'action: no_such_action'))), /操作「no_such_action」は型にありません/)
})

test('実行の台本は plugin.yaml の手順にだけ書け、どの答えの道も約束どおりでなければ断る', async () => {
  has(await problems(variant('script.yaml', t => t.replace('  prep: runs/prep.yaml', '  setup: runs/prep.yaml'))), /runs の「setup」は plugin.yaml の steps にありません/)
  // A question nobody can answer (no choices, no words) breaks every way through.
  // Only on one way through (the third answer's branch): every way is walked, not just the first.
  has(await problems(variant('runs/topic.yaml', t => t.replace('      t3:\n', '      t3:\n        - ask: 答えようのない問い\n          choices: {}\n'))), /選ぶものも書く欄もない問いです/)
})

test('宣言（plugin.yaml）や型の説明にも、本物らしい連絡先は入れられない（デモの HTML にそのまま入るため）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-run-demo-'))
  roots.push(root)
  const dir = join(root, 'sample-show-making@0.1.0')
  cpSync(DIR, dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8') + '# 担当: tantou@mihon-real.co.jp\n')
  has(await problems({ dir, data: DATA, script: SCRIPT }), /plugin\.yaml: 見本にないメールアドレス「tantou@mihon-real\.co\.jp」/)
})

test('承認の確かめは、本物の画面のデモではまだ書けない', async () => {
  has(await problems(variant('runs/script.yaml', t => t.replace('action: send,', 'action: approve,'))), /承認の確かめ（action: approve）は、本物の画面のデモではまだ見せられません/)
})

test('封をした実行（メールを読む実行）には、まだ問いを書けない（画面からは答えられず、デモに本体の答える場所が無い）', async () => {
  has(await problems(variant('runs/topic.yaml', t => t.replace('label: ネタを決める', 'label: ネタを決める\nsealed: true'))), /封をした実行（sealed: true）には、まだ ask を書けません/)
})

test('送る窓の中身にも、見本にない本物らしい連絡先は入れられない', async () => {
  has(await problems(variant('runs/expert.yaml', t => t.replace('to: ichiro@example.com', 'to: ichiro@mihon-real.co.jp'))), /見本にないメールアドレス「ichiro@mihon-real\.co\.jp」/)
})

test('手順の consult は台本の問いのどれか、押す窓は runs がある時だけ', async () => {
  has(await problems(variant('script.yaml', t => t.replace('    consult: この3案で、いちばん弱いところは？', '    consult: 台本にない問い'))), /consult は台本の consult に書いた問いのどれかです/)
  has(await problems(variant('script.yaml', t => t.replace(/^runs:\n(  .*\n)+/m, ''))), /確かめの窓は、AI の実行（runs）が送る前に開きます/)
})
