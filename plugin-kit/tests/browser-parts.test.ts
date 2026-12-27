/**
 * The company's browser Skills told to whoever builds a business plugin (src/browser-parts.ts, shared/core/browser-skill-operation.ts).
 * Two subjects that are not alike — a shipment read by its number, a course signed up for — so that no rule here fits one only.
 */
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { browserSkillOperationChanges, parseBrowserSkillOperation, type BrowserSkillOperation } from '../../shared/core/browser-skill-operation'
import { findParts, partChangeLines, partListLines, partSpec, partSpecLines, readPart } from '../src/browser-parts'
import { goLiveList } from '../src/go-live'

const KIT = join(import.meta.dirname, '..')
const home = mkdtempSync(join(tmpdir(), 'acb-kit-parts-'))
after(() => rmSync(home, { recursive: true, force: true }))

/** The form as the README shows it: what an author copies must be taken. */
const ORDERS = /渡す物と返る物は、Skill のフォルダの `operation\.yaml`[^]*?```yaml\n([^]*?)```/.exec(readFileSync(join(KIT, 'README.md'), 'utf8'))![1]
const TRAINING = readFileSync(join(KIT, 'sample-browser', 'training', 'operation.yaml'), 'utf8')
const TRAINING_WRITES = readFileSync(join(KIT, 'sample-browser', 'training', 'browser.yaml'), 'utf8')
const SEATS = `contract: 0
label: 講座の空きを調べる
about: 講座の1つについて、残りの席の数を答える
effect: read
site: training.example.com
takes: { course: { label: 講座, kind: text, key: true, heading: [講座名] } }
gives: { seats: { label: 残りの席, kind: number, required: true, heading: [残席] } }
`
const parse = (text: string): BrowserSkillOperation => { const r = parseBrowserSkillOperation(text); if (!r.ok) throw new Error(r.errors.join(' / ')); return r.value }
const refused = (text: string): string => { const r = parseBrowserSkillOperation(text); return r.ok ? '' : r.errors.join(' / ') }
/** `text` with one thing changed; a change that finds nothing to change is a mistake of the test. */
const but = (text: string, from: string, to: string): string => { assert.ok(text.includes(from), from); return text.replace(from, to) }

const skillsAt = (root: string, skills: Record<string, Record<string, string>>) => {
  for (const [name, files] of Object.entries(skills)) {
    const dir = join(root, '.claude', 'skills', name)
    mkdirSync(dir, { recursive: true })
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text)
  }
}
const company = join(home, 'company')
skillsAt(company, {
  'shipment-status': { 'SKILL.md': '# x', 'operation.yaml': ORDERS },
  'seats-left': { 'SKILL.md': '# x', 'operation.yaml': SEATS },
  'course-entry': { 'SKILL.md': '# x', 'operation.yaml': TRAINING, 'browser.yaml': TRAINING_WRITES },
  'old-form': { 'SKILL.md': '# x', 'browser.yaml': but(TRAINING_WRITES, 'training.', 'old.') },
  'plain-words': { 'SKILL.md': '# x' },
})
const PLUGIN = readFileSync(join(KIT, 'sample-outside-request', 'sample-goods-apply@0.1.0', 'plugin.yaml'), 'utf8')
const plugins = join(home, 'plugins')
const plugin = (id: string, version: string, skill: string) => {
  mkdirSync(join(plugins, `${id}@${version}`), { recursive: true })
  writeFileSync(join(plugins, `${id}@${version}`, 'plugin.yaml'), but(but(PLUGIN, 'goods-apply-form', skill), 'id: sample-goods-apply', `id: ${id}`).replace(/^version: .*$/m, `version: ${version}`))
}
plugin('answer-asks', '1.9.0', 'course-entry')
plugin('answer-asks', '1.10.0', 'shipment-status')
plugin('chase-late', '0.2.0', 'shipment-status')
const search = () => findParts(home, 'company', 'plugins')
const spec = (name: string) => { const s = search(); return partSpec(s.found.find(p => p.name === name)!, s) }

test('似ていない題材の説明書が、同じ決まりで読める（README の見本も）', () => {
  assert.deepEqual(Object.keys(parse(ORDERS).gives), ['state', 'shipped_on'])
  assert.equal(parse(SEATS).gives.seats.kind, 'number')
  assert.equal(parse(TRAINING).site, null)
})

test('画面のたどり方・アドレス・権限は、書く場所が無い', () => {
  for (const key of ['url: /orders', 'steps: [押す]', 'selector: "#a"', 'writes: []', 'who: [admin]']) assert.match(refused(`${ORDERS}${key}\n`), /知らない項目/, key)
  assert.match(refused(but(ORDERS, 'site: sales.example.com', 'site: https://sales.example.com/orders')), /site/)
  assert.match(refused(but(ORDERS, 'label: 出荷日, kind: date', 'label: 出荷日, kind: date, script: x')), /知らない項目「script」/)
  // Free words have no kind: read as they stand, for a text field alone (a write's receipt always has one).
  assert.equal(parse(but(ORDERS, 'label: 出荷日, kind: date', 'label: 備考')).gives.shipped_on.kind, 'text')
  assert.match(refused(but(ORDERS, 'label: 出荷日, kind: date', 'label: 備考, kind: text')), /kind を書きません/)
  assert.match(refused(`${TRAINING}gives: { no: { label: 受付番号 } }\n`), /kind は/)
})

test('読む手順は、どの1件かと、無ければ答えにならない物を必ず言う', () => {
  assert.match(refused(but(ORDERS, ', key: true, heading: [注文番号]', '')), /key: true/)
  assert.match(refused(but(ORDERS, 'kind: code, key: true', 'kind: number, key: true')), /code か text/)
  // Where to look and how the site says a choice may be left out: the reader judges.
  assert.deepEqual(parse(but(but(ORDERS, 'key: true, heading: [注文番号]', 'key: true'), 'options: { waiting: [未出荷, 準備中], shipped: [出荷済み] }', 'options: [waiting, shipped]')).gives.state.options, { waiting: [], shipped: [] })
  assert.match(refused(but(ORDERS, 'options: { waiting: [未出荷, 準備中], shipped: [出荷済み] }', 'options: [waiting, waiting]')), /options/)
  assert.match(refused(but(ORDERS, ', required: true', '')), /required: true/)
  assert.match(refused(but(SEATS, 'kind: text, key: true, heading: [講座名]', 'kind: text, key: true, heading: [残席]')), /同じ heading/)
})

test('1つの言葉が2つの選択肢を指す説明書は断る（字の幅が違っても）', () => {
  assert.match(refused(but(ORDERS, 'shipped: [出荷済み]', 'shipped: [準備中]')), /同じ言葉/)
  assert.match(refused(but(but(ORDERS, '準備中]', 'A1]'), 'shipped: [出荷済み]', 'shipped: [Ａ１]')), /同じ言葉/)
})

test('送る手順の説明書は、隣の browser.yaml と違うことを言えない', () => {
  const dir = join(home, 'pair', 'course-entry')
  const said = (op: string, writes: string | null) => {
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'operation.yaml'), op)
    if (writes !== null) writeFileSync(join(dir, 'browser.yaml'), writes)
    const r = readPart(dir)
    return typeof r === 'string' ? r : ''
  }
  assert.equal(said(TRAINING, TRAINING_WRITES), '')
  assert.match(said(TRAINING, null), /browser\.yaml（書き込み先）が要ります/)
  assert.match(said(ORDERS, TRAINING_WRITES), /別の Skill に分けて/)
  assert.match(said(but(TRAINING, 'label: 講座,', 'label: 講座の名前,'), TRAINING_WRITES), /takes の「講座の名前」.*bind の「講座」/)
  assert.match(said(`${TRAINING}site: training.example.com\n`, TRAINING_WRITES), /browser\.yaml に1回だけ/)
  const number = `${TRAINING}gives: { no: { label: 受付番号, kind: code } }\n`
  assert.match(said(number, TRAINING_WRITES), /receipt の見出しにありません/)
  assert.equal(said(number, but(TRAINING_WRITES, 'bind: {', 'receipt: { label: 受付番号, number: "T-{n}" }\n    bind: {')), '')
})

test('一覧は、ブラウザの手順だけを出し、説明書がまだ無い物もそう言う', () => {
  const s = search()
  assert.deepEqual(s.found.map(p => p.name), ['course-entry', 'old-form', 'seats-left', 'shipment-status'])
  assert.match(partListLines(s).join('\n'), /old-form「説明書がまだありません」/)
  assert.match(partListLines(findParts(home, 'nowhere', null)).join('\n'), /見つかりませんでした。\n見た場所: .*nowhere（ありません）/)
})

test('使っている業務は、それぞれの新しい版だけから数え、読めない業務は「無い」にしない', () => {
  assert.deepEqual(spec('shipment-status').usedBy.map(u => `${u.plugin}@${u.version}`), ['見本の備品の購入申請@1.10.0', '見本の備品の購入申請@0.2.0'])
  assert.deepEqual(spec('course-entry').usedBy, [])
  const dir = join(plugins, 'broken@1.0.0')
  mkdirSync(dir)
  writeFileSync(join(dir, 'plugin.yaml'), 'id: [')
  // Wherever users are listed, a plugin that cannot be read is told.
  const s = search()
  const course = s.found.find(p => p.name === 'course-entry')!
  for (const lines of [partListLines(s), partSpecLines(partSpec(course, s)), partChangeLines(course, course.dir, s).lines]) assert.match(lines.join('\n'), /分かりません: .*broken@1\.0\.0/)
  assert.match(partSpecLines(partSpec(course, s)).join('\n'), /読めた業務の中にはありません/)
  rmSync(dir, { recursive: true })
})

test('ファイルから分からない事（会社の承認・使う人の許可）と、確かめられない事を「できた」と言わない', () => {
  for (const name of ['shipment-status', 'course-entry']) assert.deepEqual([spec(name).approvedInCompany, spec(name).mayUse], ['このコマンドでは分かりません', 'このコマンドでは分かりません'])
  assert.match(spec('course-entry').proof, /受け付けた事までしか/)
  assert.deepEqual(spec('seats-left').sameSite, [])
  assert.match(partSpecLines(spec('shipment-status')).join('\n'), /state「出荷の状態」: 選ぶ（waiting \/ shipped）/)
})

test('サイトの見出しと言葉を直しても業務は動く。返る物を減らす・種類を変えると断る', () => {
  const now = (from: string, to: string) => browserSkillOperationChanges(parse(ORDERS), parse(but(ORDERS, from, to)))
  const none = { breaks: [], asks: [] }
  assert.deepEqual(now('heading: [出荷状況]', 'heading: [配送の状況]'), none)
  assert.deepEqual(now('[未出荷, 準備中]', '[未出荷, 準備中, 手配中]'), none)
  assert.match(now('  shipped_on: { label: 出荷日, kind: date }\n', '').breaks.join(), /shipped_on.*無くなりました/)
  assert.match(now('label: 出荷日, kind: date', 'label: 出荷日, kind: code').breaks.join(), /kind/)
  assert.match(now(', shipped: [出荷済み]', '').breaks.join(), /shipped.*無くなりました/)
  assert.match(now('gives:\n', '  branch: { label: 支店, kind: text }\ngives:\n').breaks.join(), /省けない「branch」/)
  assert.deepEqual(now('gives:\n', '  branch: { label: 支店, kind: text, required: false }\ngives:\n'), none)
  // The same ids, another meaning: a machine cannot tell, a person is asked.
  const moved = now('waiting: [未出荷, 準備中], shipped: [出荷済み]', 'waiting: [未出荷], shipped: [出荷済み, 準備中]')
  assert.deepEqual([moved.breaks.length, moved.asks.length], [0, 1])
  assert.match(moved.asks[0], /「準備中」.*「waiting」から「shipped」/)
})

test('動かなくなる変更は、使っている業務の名前と一緒に断る', () => {
  const was = join(home, 'was', 'shipment-status')
  mkdirSync(was, { recursive: true })
  writeFileSync(join(was, 'operation.yaml'), but(ORDERS, 'label: 出荷日, kind: date', 'label: 出荷日, kind: code'))
  const part = search().found.find(p => p.name === 'shipment-status')!
  const r = partChangeLines(part, was, search())
  assert.equal(r.ok, false)
  assert.equal(r.lines.filter(l => l.includes('備品の購入申請')).length, 2)
  assert.equal(partChangeLines(part, part.dir, search()).ok, true)
  assert.equal(partChangeLines(part, join(home, 'gone'), search()).ok, false)
})

test('本番の前の一覧は、読むだけの手順も受け取り、「見るだけ」のサイトとして出す（承認も事前テストも言わない）', () => {
  const uses = but(PLUGIN, 'goods-apply-form', 'shipment-status')
  const real = but(ORDERS, 'sales.example.com', 'sales.acme-corp.co.jp')
  const r = goLiveList(uses, [{ name: 'shipment-status', text: null, operation: real }])
  if (!r.ok) throw new Error(r.problems.join())
  const said = r.items.map(i => [i.what, ...i.details].join('\n')).join('\n')
  assert.match(said, /sales\.acme-corp\.co\.jp：段階は「見るだけ」/)
  assert.doesNotMatch(said, /Skill の承認|事前テスト|「変えてよい」を付けます/)
  assert.equal(goLiveList(uses, [{ name: 'shipment-status', text: null }]).ok, false)
  // The writes of a site one Skill reads and another writes to need the higher level.
  const both = goLiveList(but(PLUGIN, '[goods-apply-form]', '[shipment-status, course-entry]'), [
    { name: 'course-entry', text: but(TRAINING_WRITES, 'training.acb-twin.test', 'sales.acme-corp.co.jp'), operation: TRAINING }, { name: 'shipment-status', text: null, operation: real },
  ])
  assert.match(both.ok ? both.items.flatMap(i => i.details).join('\n') : both.problems.join(), /sales\.acme-corp\.co\.jp：段階は「変えてよい」/)
})

test('コマンドから：一覧・1つの中身・直した時の確かめ・本番の前の一覧', () => {
  const kit = (...args: string[]) => spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), ...args], { cwd: home, encoding: 'utf8' })
  const at = ['--skills', 'company', '--plugins', 'plugins']
  const listed = JSON.parse(kit('connectors', ...at, '--json').stdout) as { browserSkills: { found: Array<{ name: string; usedBy: unknown[] }> } }
  assert.deepEqual(listed.browserSkills.found.map(p => [p.name, p.usedBy.length]), [['course-entry', 0], ['old-form', 0], ['seats-left', 0], ['shipment-status', 2]])
  assert.match(kit('connectors', 'seats-left', ...at).stdout, /残りの席/)
  assert.equal(kit('connectors', 'nobody', ...at).status, 1)
  assert.equal(kit('connectors', 'shipment-status', ...at, '--before', join('was', 'shipment-status', 'operation.yaml')).status, 1)
  assert.equal(kit('connectors', 'shipment-status', ...at, '--before', join('company', '.claude', 'skills', 'shipment-status')).status, 0)
  // A folder that is not there is not the one around it.
  assert.equal(kit('connectors', 'shipment-status', ...at, '--before', join('company', '.claude', 'skills', 'shipment-status', 'gone')).status, 1)
  // Two declarations of one Skill are not one of them.
  const course = join('company', '.claude', 'skills', 'course-entry')
  writeFileSync(join(home, course, 'old.yaml'), TRAINING_WRITES)
  assert.match(kit('go-live', join('plugins', 'chase-late@0.2.0'), join(course, 'browser.yaml'), join(course, 'old.yaml')).stderr, /「course-entry」が2つ/)
  const live = kit('go-live', join('plugins', 'chase-late@0.2.0'), join('company', '.claude', 'skills', 'shipment-status', 'operation.yaml'))
  assert.equal(live.status, 0, live.stderr)
})
