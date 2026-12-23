/**
 * What building the cost-sheet plugin (the kit's own dogfooding, 2026-12-19) showed the kit lacked: a start for a
 * plugin that lives only in ACB, refusals that say which part matched, the CI layout in the template, a quieter hint
 * for screens that look things up from a table, a preview that names each person once and says what may still
 * change a finished record, and a screen test that catches 「null」 on screen.
 */
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { checkFolder, uiFindings, type Finding } from '../src/checker'
import { ACB_ONLY_DATA, ACB_ONLY_DIR, SAMPLE_DATA, SAMPLE_DIR, createPlugin } from '../src/create'
import { loadPlugin } from '../src/load'
import { renderPreview } from '../src/preview'
import { strayEmptyValues } from '../src/screen-text'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const tmp = () => { const r = mkdtempSync(join(tmpdir(), 'acb-kit-dogfood-')); roots.push(r); return r }

/** The ACB-only sample copied with `edits` (file → [from, to]) applied, then checked with its sample company. */
function acbOnlyVariant(edits: Record<string, Array<[string | RegExp, string]>>) {
  const dir = join(tmp(), 'sample-team-requests@0.1.0')
  cpSync(ACB_ONLY_DIR, dir, { recursive: true })
  for (const [file, changes] of Object.entries(edits)) {
    let text = readFileSync(join(dir, file), 'utf8')
    for (const [from, to] of changes) { const before = text; text = text.replace(from, to); assert.notEqual(text, before, `edit did not apply: ${String(from)}`) }
    writeFileSync(join(dir, file), text)
  }
  return checkFolder(dir, ACB_ONLY_DATA)
}
const uiOps = (fs: Finding[]) => fs.filter(f => f.rule === 'ui-op')

// 1. create --kind

test('ACB の中だけの見本は、つなぎ先も外への操作も持たず、--strict で通る', () => {
  const r = checkFolder(ACB_ONLY_DIR, ACB_ONLY_DATA)
  assert.deepEqual(r.findings.filter(f => f.severity !== 'info'), [])
  assert.ok(r.manifest)
  assert.equal(r.manifest.uses, null)
  assert.equal(r.pkg.mapping, null)
})

test('create --kind acb-only は ACB の中だけの見本から作り、つなぎ先を持ち込まない', () => {
  const into = tmp()
  const made = createPlugin('team-desk', '社内の窓口', into, 'acb-only')
  assert.ok(!existsSync(join(into, 'connectors')))
  const yaml = readFileSync(join(made.dir, 'plugin.yaml'), 'utf8')
  assert.match(yaml, /^id: team-desk$/m)
  assert.doesNotMatch(yaml, /connector|operations/)
  const r = checkFolder(made.dir, made.data)
  assert.deepEqual(r.findings.filter(f => f.severity === 'error'), [])
})

test('create --kind connector（既定）はこれまでどおり法人営業の見本と練習用のつなぎ先から作る', () => {
  const into = tmp()
  const made = createPlugin('field-sales', '外回り', into)
  assert.ok(existsSync(join(into, 'connectors', 'sample-hub@0.1.0', 'plugin.yaml')))
  assert.match(readFileSync(join(made.dir, 'plugin.yaml'), 'utf8'), /^connector: sample-hub/m)
})

test('create は知らない --kind を断る', () => {
  assert.throws(() => createPlugin('x-plugin', 'x', tmp(), 'hubspot' as never), /--kind/)
})

// 2. which part of a type name matched

test('型の名前がプラグインの id を丸ごと含んで断られたとき、そう言う（単語が1つ同じなだけなら通る）', () => {
  const whole = acbOnlyVariant({ 'plugin.yaml': [['types: [request]', 'types: [sample_team_requests_log]']] })
  const msg = whole.findings.find(f => f.rule === 'package' && f.message.includes('sample_team_requests_log'))?.message ?? ''
  assert.match(msg, /当たったところ: プラグインの id「sample-team-requests」がそのまま入っています/)
  const one = acbOnlyVariant({ 'plugin.yaml': [['types: [request]', 'types: [team_request]']] })
  assert.equal(one.findings.some(f => f.rule === 'package' && f.message.includes('team_request') && f.message.includes('プラグインの名前')), false)
})

test('型の名前が置き場所の言葉で断られたとき、その言葉を言う', () => {
  const r = acbOnlyVariant({ 'plugin.yaml': [['types: [request]', 'types: [custom_request]']] })
  const msg = r.findings.find(f => f.rule === 'package' && f.message.includes('custom_request'))?.message ?? ''
  assert.match(msg, /当たったところ: 「custom」は置き場所を表す言葉です/)
})

// 3. the CI layout in the plugin repository's template

test('雛形は CI と同じ並び（core/ と plugin/）で fixtures を読み、package.json が ES module にする', () => {
  const template = join(KIT, 'templates', 'plugin-repo')
  assert.equal(JSON.parse(readFileSync(join(template, 'package.json'), 'utf8')).type, 'module')
  const spec = readFileSync(join(template, 'tests', 'ui', 'screens.spec.ts'), 'utf8')
  const from = /from '([^']+\/ui-test\/fixtures)'/.exec(spec)?.[1] ?? ''
  // In CI the plugin is checked out at <ws>/plugin and the core at <ws>/core.
  const ws = '/ws'
  assert.equal(relative(ws, resolve(ws, 'plugin', 'tests', 'ui', from)), join('core', 'plugin-kit', 'ui-test', 'fixtures'))
  const workflow = readFileSync(join(template, '.github', 'workflows', 'acb-plugin.yml'), 'utf8')
  assert.match(workflow, /path: plugin\n/)
  assert.match(workflow, /path: core\n/)
  for (const doc of ['README.md', 'CLAUDE.md']) assert.match(readFileSync(join(template, doc), 'utf8'), /core\/.*plugin\//, doc)
  assert.match(readFileSync(join(KIT, 'README.md'), 'utf8'), /"type": "module"/)
})

test('雛形の .gitignore は、テスト会社の置き場（サインインと鍵）と書き出したデモを git に入れない', () => {
  const repo = tmp()
  cpSync(join(KIT, 'templates', 'plugin-repo'), repo, { recursive: true })
  execFileSync('git', ['init', '-q', repo])
  const ignored = (path: string) => spawnSync('git', ['-C', repo, 'check-ignore', '-q', path]).status === 0
  for (const path of ['.acb-kit/real/secrets/accounts.json', '.acb-kit/real/secrets/kek', 'my-plugin-0.1.0.demo.html']) assert.ok(ignored(path), path)
  for (const path of ['my-plugin@0.1.0/plugin.yaml', 'my-plugin.sample.json', 'demo/script.yaml', 'acceptance/a1.yaml']) assert.ok(!ignored(path), path)
})

// 4. the hint for ops the checker cannot read

test('表から引く画面の hasOwnProperty.call は橋の呼び出しとして数えない', () => {
  const r = checkFolder(ACB_ONLY_DIR, ACB_ONLY_DATA)
  assert.deepEqual(uiOps(r.findings), [])
})

test('文字で書かれていない操作名は、ファイルごとに1回だけ案内する', () => {
  const r = acbOnlyVariant({ 'ui/index.js': [
    ["window.acb.call('records.query'", 'window.acb.call(OPS.list'],
    ["window.acb.call('records.act'", 'window.acb.call(OPS.act'],
  ] })
  const hints = uiOps(r.findings)
  assert.equal(hints.length, 1, JSON.stringify(hints))
  assert.equal(hints[0].severity, 'info')
  assert.match(hints[0].message, /2 か所/)
})

test('使う操作を宣言した画面には案内を出さず、宣言した操作を橋と照らす', () => {
  const declared = (ops: string) => acbOnlyVariant({ 'ui/index.js': [
    ["window.acb.call('records.query'", 'window.acb.call(OPS.list'],
    [/^/, `// acb-kit ops: ${ops}\n`],
  ] })
  assert.deepEqual(uiOps(declared('records.query, records.act').findings), [])
  const bad = uiOps(declared('records.query, records.delete').findings)
  assert.equal(bad.length, 1)
  assert.equal(bad[0].severity, 'error')
  assert.match(bad[0].message, /records\.delete/)
})

test('uiFindings: acb 以外の .call( でも、操作名が文字なら橋の呼び出しとして確かめる', () => {
  const { manifest, types, pkg } = checkFolder(ACB_ONLY_DIR, ACB_ONLY_DATA)
  assert.ok(manifest)
  const file = { path: 'ui/x.js', bytes: new TextEncoder().encode("bridge.call('records.delete', {})") }
  const found = uiFindings(manifest, types, { ...pkg, files: [file] })
  assert.ok(found.some(f => f.severity === 'error' && f.message.includes('records.delete')))
})

// 5. the preview

test('下見: 役割も管理者も持つ人を1回だけ書く', () => {
  const out = renderPreview(loadPlugin(ACB_ONLY_DIR, ACB_ONLY_DATA).world)
  const line = out.split('\n').find(l => l.startsWith('- 「引き受ける」')) ?? ''
  assert.equal(line, '- 「引き受ける」: 鈴木（担当）・高橋（取りまとめ役・管理者）')
})

test('下見: 終わった記録でも、動かす・直す操作とできる人を書く', () => {
  const out = renderPreview(loadPlugin(ACB_ONLY_DIR, ACB_ONLY_DATA).world)
  const done = out.split('## ').find(s => s.includes('備品の棚卸し')) ?? ''
  assert.match(done, /「開き直す」→ 受けた（open）（ひとことメモが要ります）: 高橋（取りまとめ役・管理者）/)
  assert.match(done, /「かかった時間を直す」（状態は変わりません）: 鈴木（担当）・高橋（取りまとめ役・管理者）/)
  assert.doesNotMatch(done, /終わっています。だれの番でもありません。$/m)
})

test('下見: 直す操作のない終わった記録は、そう書く', () => {
  const out = renderPreview(loadPlugin(SAMPLE_DIR, SAMPLE_DATA).world)
  const won = out.split('## ').find(s => s.includes('みほん商事 研修')) ?? ''
  // reopen is not via plugin: still listed, marked as the core's screen.
  assert.match(won, /「進めている状態に戻す」→ 進めている（open）（ひとことメモが要ります）（本体の画面から）: 小川（営業の責任者）/)
})

// 6. 「null」 on screen

test('画面の文字に null / undefined があれば見つけ、言葉の一部は見逃す', () => {
  assert.equal(strayEmptyValues('期日 null').length, 1)
  assert.equal(strayEmptyValues('担当: undefined さん').length, 1)
  assert.deepEqual(strayEmptyValues('期日はまだ決まっていません nullable annulled'), [])
})

test('type-rule: 足りないと言われても入れる操作がない欄を求める決まりは、名前を出して知らせる', () => {
  const root = tmp()
  const dir = join(root, 'sample-time-sheet@0.1.0')
  cpSync(join(KIT, 'sample-acb-only', 'sample-time-sheet@0.1.0'), dir, { recursive: true })
  const type = join(dir, 'types/work_entry.md')
  const text = readFileSync(type, 'utf8')
  const withRule = (rule: string) => {
    writeFileSync(type, text.replace('actions:\n', `rules:\n  ${rule}\nactions:\n`))
    return checkFolder(dir).findings.filter(f => f.rule === 'type-rule' && f.where.includes('rules.')).map(f => f.message).join()
  }
  assert.match(withRule('long_day: { when: { hours: { gte: 6 } }, need: { work_date: { filled: true } }, say: 見本 }'), /欄 「日付」（work_date） を、後から入れる操作がありません/)
  assert.equal(withRule('dated: { when: { work_date: { gte: "2026-12-01" } }, need: { hours: { gt: 0 } }, say: 見本 }'), '')
})

test('下見: 決まりに合っていない今の記録の数と、どれに何が足りないかを書く（決まりがなければ書かない）', () => {
  assert.doesNotMatch(renderPreview(loadPlugin(SAMPLE_DIR, SAMPLE_DATA).world), /合っていない/)
  const dir = join(tmp(), 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const type = join(dir, 'types/deal.md')
  writeFileSync(type, readFileSync(type, 'utf8').replace('actions:\n', 'rules:\n  high_first: { when: { confidence: b }, need: { next_step: { filled: true }, close_date: { filled: true } }, say: 見本 }\nactions:\n'))
  const out = renderPreview(loadPlugin(dir, SAMPLE_DATA).world)
  assert.match(out, /合っていない今の記録 1件（見本の会社で）/)
  assert.match(out, /「みほん商事 新規導入」（deal-000001）: 決まり「high_first」に 受注予定日 が足りません/)
})
