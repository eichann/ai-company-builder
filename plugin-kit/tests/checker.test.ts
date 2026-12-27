/**
 * Each checker rule against one sample that breaks it (the kit's sample with one change), and the sample
 * itself passing with no error. A rule removed from the checker fails its test here.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { checkFolder, computeRecordFindings, seenNumberFindings, uiCalls, type Finding, type RuleId } from '../src/checker'
import { askedAiFindings } from '../src/asked-ai'
import { APP_UI_VERSION } from '../src/contract'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { emptyGuards } from '../src/type-rules'
import { parseTypeFile } from '../../shared/core/record-types'

const BUYING_DIR = fileURLToPath(new URL('../sample-approval/sample-buying@0.1.0', import.meta.url))

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** The sample copied to a temp folder with `edits` applied: file → [from, to] pairs (or the whole new text). */
function variant(edits: Record<string, Array<[string | RegExp, string]> | string>, dataEdit?: (d: Record<string, unknown>) => void) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-'))
  roots.push(root)
  const dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  for (const [file, change] of Object.entries(edits)) {
    const path = join(dir, file)
    if (typeof change === 'string') { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, change); continue }
    let text = readFileSync(path, 'utf8')
    for (const [from, to] of change) {
      const before = text
      text = text.replace(from, to)
      assert.notEqual(text, before, `edit did not apply to ${file}: ${String(from)}`)
    }
    writeFileSync(path, text)
  }
  const data = JSON.parse(readFileSync(SAMPLE_DATA, 'utf8'))
  dataEdit?.(data)
  const dataPath = join(root, 'sample.json')
  writeFileSync(dataPath, JSON.stringify(data))
  return checkFolder(dir, dataPath)
}

const errors = (fs: Finding[], rule: RuleId) => fs.filter(f => f.rule === rule && f.severity === 'error')
const warnings = (fs: Finding[], rule: RuleId) => fs.filter(f => f.rule === rule && f.severity === 'warning')

test('the kit sample passes with no error', () => {
  const r = checkFolder(SAMPLE_DIR, SAMPLE_DATA)
  assert.deepEqual(r.findings.filter(f => f.severity === 'error'), [])
  assert.match(r.fingerprint ?? '', /^[0-9a-f]{64}$/)
})

test('package: the core validator refuses a broken declaration', () => {
  const r = variant({ 'plugin.yaml': [[/^contract: 2$/m, 'contract: 9']] })
  assert.ok(errors(r.findings, 'package').length > 0)
  assert.equal(r.manifest, null)
})

test('create_who と unique: 宣言のない役割は package で止め、同じ物は1つだけは info で言う', () => {
  const at = (lines: string) => variant({ 'types/deal.md': [['actions:\n', `${lines}actions:\n`]] })
  const undeclared = at('create_who: [role:nobody]\n')
  assert.match(errors(undeclared.findings, 'package').map(f => f.message).join('\n'), /create_who「role:nobody」は、このプラグインの roles にない役割です/)
  const ok = at('create_who: [role:sales_manager, ai]\nunique:\n  one_purpose: { fields: [purpose, next_step] }\n')
  assert.deepEqual(ok.findings.filter(f => f.severity === 'error'), [])
  assert.deepEqual(ok.findings.filter(f => f.rule === 'unique').map(f => [f.severity, f.where]), [['info', 'types/deal.md: unique.one_purpose']])
  // A key on a field that is not the server's, or of a kind not compared by value, is the type check's refusal.
  assert.ok(errors(at('unique:\n  by_title: { fields: [title] }\n').findings, 'package').length > 0)
})

test('package: a mapping that writes a non-money field into the outside amount the money field reads', () => {
  const r = variant({
    'mapping.yaml': [
      ['next_step:  { from: hs_next_step, write: true }', 'next_step:  { from: amount, write: true }'],
      ['amount:     { from: amount, write: true }', 'amount:     { from: amount, write: false }'],
    ],
  })
  assert.ok(errors(r.findings, 'package').some(f => f.message.includes('「deal」の欄「next_step」') && f.message.includes('お金の欄「amount」')), JSON.stringify(r.findings))
})

test('package: a folder name that is not <id>@<version>', () => {
  const r = variant({ 'plugin.yaml': [[/^version: 0\.1\.0$/m, 'version: 0.2.0']] })
  assert.ok(errors(r.findings, 'package').some(f => f.message.includes('sample-corporate-sales@0.2.0')))
})

test('dead-end: a state no action leaves', () => {
  // Without take_back and the AI's two actions nothing leaves after_meeting.
  const r = variant({ 'types/deal.md': [[/^ {2}finish_after_meeting:.*\n/m, ''], [/^ {2}cannot_reflect:.*\n/m, ''], [/^ {2}take_back:.*\n/m, '']] })
  assert.ok(errors(r.findings, 'dead-end').some(f => f.where.includes('after_meeting')))
})

test('ai-turn-no-human: an AI turn nobody can take back', () => {
  const r = variant({ 'types/deal.md': [[/^ {2}take_back:.*\n/m, '']] })
  assert.ok(errors(r.findings, 'ai-turn-no-human').some(f => f.where.includes('after_meeting')))
})

test('ai-turn-no-human: an ai_turn step on a type with no assignee or next actor', () => {
  const r = variant({ 'plugin.yaml': [['for: { type: deal, state: after_meeting }', 'for: { type: customer, state: active }']] })
  assert.ok(errors(r.findings, 'ai-turn-no-human').some(f => f.where.includes('reflect_meeting')))
})

test('step-name: a step whose run name the app would silently skip (over 40 characters with the plugin id) is stopped', () => {
  const named = (step: string) => variant({ 'plugin.yaml': [['  reflect_meeting:\n', `  ${step}:\n`]] }).findings.filter(f => f.rule === 'step-name')
  // `sample-corporate-sales__reflect_meeting` is 39: it runs.
  assert.deepEqual(variant({}).findings.filter(f => f.rule === 'step-name'), [])
  assert.deepEqual(named('reflect_meeting1'), [])
  const long = named('reflect_meeting12')
  assert.deepEqual(long.map(f => [f.severity, f.where]), [['error', 'plugin.yaml: steps.reflect_meeting12']])
  assert.match(long[0].message, /41 文字/)
})

test('outside-no-approvals: a step the AI runs by itself without approvals is told what it cannot use; a step that uses no operation, nothing', () => {
  const said = (tools: string, edits: Array<[string | RegExp, string]> = []) =>
    variant({ 'plugin.yaml': [['    tools: [records]\n', `    tools: ${tools}\n`], ...edits] }).findings.filter(f => f.rule === 'outside-no-approvals')
  // What else asks depends on the connector and the company: info, never a warning (`check --strict` passes).
  assert.deepEqual(said('[records, plugin_operations]').map(f => [f.severity, f.where]), [['info', 'plugin.yaml: steps.reflect_meeting']])
  // An operation that moves money always asks: a warning naming it.
  const money = said('[records, plugin_operations]', [['    decision: true\n', '    decision: true\n    moves_money: true\n']])
  assert.deepEqual(money.map(f => f.severity), ['warning'])
  assert.match(money[0]!.message, /update_deal/)
  assert.deepEqual(said('[records, plugin_operations, approvals]'), [])
  // A step that uses no operation (records only), and a person's step: nothing to say.
  assert.deepEqual(variant({}).findings.filter(f => f.rule === 'outside-no-approvals'), [])
  // A step that only reads (the portal care's automatic look-up: calls, no operation): nothing.
  const care = checkFolder(join(import.meta.dirname, '../../server/tests/fixtures/plugins/sample-portal-care'))
  assert.ok(care.manifest?.steps.auto_look_up)
  assert.deepEqual(care.findings.filter(f => f.rule === 'outside-no-approvals'), [])
})

test('step-records: a step that uses records says what it may do when it runs by itself', () => {
  const say = (step: string) => variant({ 'plugin.yaml': [['    tools: [records]\n', `    tools: [records]\n    ${step}\n`]] }).findings.filter(f => f.rule === 'step-records' && f.where.endsWith('reflect_meeting'))
  // Not said: told, never stopped (a plugin in use says nothing).
  assert.deepEqual(variant({}).findings.filter(f => f.rule === 'step-records').map(f => f.severity), ['info', 'info'])
  assert.deepEqual(say('actions: [deal.finish_after_meeting]\n    creates: []'), [])
  // A person's action (`who`), and one the AI may take but not in a run (`via`).
  assert.deepEqual(say('actions: [deal.reopen]\n    creates: []').map(f => f.severity), ['error'])
  const noRun = variant({ 'plugin.yaml': [['    tools: [records]\n', '    tools: [records]\n    actions: [deal.set_next]\n']], 'types/deal.md': [['args: { next_step: text }, via: [screen, plugin, run] }', 'args: { next_step: text }, via: [screen, plugin] }']] })
  assert.ok(errors(noRun.findings, 'step-records').some(f => f.message.includes('deal.set_next')))
})

test('not-written-back: a field the AI changes by an action, written back by the mapping, with no way to write it back', () => {
  const said = (r: ReturnType<typeof variant>) => r.findings.filter(f => f.rule === 'not-written-back')
  // The sample's state step changes 次のアクション by actions only: ACB changes, the outside deal does not.
  const sample = said(variant({}))
  assert.ok(sample.length > 0 && sample.every(f => f.severity === 'info' && f.where.endsWith('reflect_meeting') && /次のアクション/.test(f.message) && /plugin_operations/.test(f.message)))
  // With the operation tool, it can write back: nothing said.
  assert.deepEqual(said(variant({ 'plugin.yaml': [['    tools: [records]\n', '    tools: [records, plugin_operations]\n']] })), [])
  // A field ACB alone keeps (not written back): nothing said.
  assert.deepEqual(said(variant({ 'mapping.yaml': [['next_step:  { from: hs_next_step, write: true }', 'next_step:  { from: hs_next_step, write: false }']] })), [])
  // A step started by a meeting's minutes never has the operation tool: said with its own reason.
  const when = said(variant({ 'plugin.yaml': [[/  reflect_meeting:\n[\s\S]*?tools: \[records\]\n/, '  reflect_meeting:\n    label: 打ち合わせの中身を案件に反映する\n    when: { minutes_read: { about: deal } }\n    start: ai_turn\n    procedure: { default: steps/reflect-meeting.md, overridable: false }\n    tools: [records]\n    actions: [deal.set_next]\n    creates: []\n']] }))
  assert.equal(when.length, 1)
  assert.match(when[0].message, /きっかけで動く手順は、つなぎ先の操作を使えません/)
})

test('role-unassigned: a role the flow uses that nobody in the sample holds', () => {
  const r = variant({}, d => { d.roles = { sales_manager: [] } })
  assert.ok(errors(r.findings, 'role-unassigned').some(f => f.message.includes('sales_manager')))
})

test('setting-unread: a setting nothing mentions is called out', () => {
  const r = variant({ 'plugin.yaml': [['settings:\n', 'settings:\n  unused_knob: { label: 使わない設定, kind: boolean, default: false }\n']] })
  const w = warnings(r.findings, 'setting-unread').find(f => f.where.includes('unused_knob'))
  assert.ok(w)
  assert.match(w.message, /どこにも出てきません/)
})

test('ui-op: a screen calling an op the bridge does not have', () => {
  const r = variant({ 'ui/index.js': [["window.acb.call('records.query'", "window.acb.call('records.delete'"]] })
  assert.ok(errors(r.findings, 'ui-op').some(f => f.message.includes('records.delete')))
})

test('ui-app: up to the app\'s own number is told (an older app shows no screen of it), a later one is an error', () => {
  assert.deepEqual(variant({}).findings.filter(f => f.rule === 'ui-app'), [])
  for (let n = 1; n <= APP_UI_VERSION; n++) {
    const r = variant({ 'plugin.yaml': [['bridge: 3', `bridge: 3\n  app: ${n}`]] }).findings
    assert.equal(errors(r, 'ui-app').length, 0, `app: ${n}`)
    assert.equal(warnings(r, 'ui-app').length, 1, `app: ${n}`)
  }
  // 1 is the unwritten default: the way out is to leave it out.
  assert.match(warnings(variant({ 'plugin.yaml': [['bridge: 3', 'bridge: 3\n  app: 1']] }).findings, 'ui-app')[0].message, /消してください/)
  assert.equal(errors(variant({ 'plugin.yaml': [['bridge: 3', `bridge: 3\n  app: ${APP_UI_VERSION + 1}`]] }).findings, 'ui-app').length, 1)
  // From app 3 the maker is told that changing calls come only on a press (a save on blur or a timer is refused).
  const note = (n: number) => warnings(variant({ 'plugin.yaml': [['bridge: 3', `bridge: 3\n  app: ${n}`]] }).findings, 'ui-app')[0].message
  assert.match(note(3), /押したその場で呼んだ時だけ/)
  assert.doesNotMatch(note(2), /押したその場/)
})

/** The sample as a screen of bridge 1 (its 業務の関数 needs bridge 3, so it goes too). */
const BRIDGE_1: Array<[string | RegExp, string]> = [['bridge: 3', 'bridge: 1'], [/# 業務の関数（表）[\s\S]*?\n(?=steps:)/, '']]

test('ui-op: an op of bridge 2 on a screen of bridge 1 (an older app would show the screen and refuse the call)', () => {
  const call = "window.acb.call('me.roles', {}); window.acb.call('records.query'"
  const one = variant({ 'ui/index.js': [["window.acb.call('records.query'", call]], 'plugin.yaml': BRIDGE_1 })
  assert.ok(errors(one.findings, 'ui-op').some(f => f.message.includes('me.roles') && f.message.includes('bridge: 2')), JSON.stringify(one.findings))
  const two = variant({ 'ui/index.js': [["window.acb.call('records.query'", call]], 'plugin.yaml': [...BRIDGE_1, ['bridge: 1', 'bridge: 2']] })
  assert.ok(!errors(two.findings, 'ui-op').some(f => f.message.includes('me.roles')), JSON.stringify(two.findings))
})

test('ui-op: a bridge-2 op through an optional call, or in a second ops comment, is flagged too', () => {
  const optional = variant({ 'ui/index.js': [["window.acb.call('records.query'", "window.acb.call?.('me.roles', {}); window.acb.call('records.query'"]], 'plugin.yaml': BRIDGE_1 })
  assert.ok(errors(optional.findings, 'ui-op').some(f => f.message.includes('me.roles')), JSON.stringify(optional.findings))
  const twice = variant({ 'ui/index.js': [["window.acb.call('records.query'", "// acb-kit ops: records.query\n// acb-kit ops: me.roles\nwindow.acb.call(OPS[0], {}); window.acb.call('records.query'"]], 'plugin.yaml': BRIDGE_1 })
  assert.ok(errors(twice.findings, 'ui-op').some(f => f.message.includes('me.roles')), JSON.stringify(twice.findings))
})

test('ui-op: an op with _ in its name (records.made_files, records.request_ok) is read whole from an ops comment', () => {
  const r = variant({ 'ui/index.js': [["window.acb.call('records.query'", "// acb-kit ops: records.query, records.request_ok\nwindow.acb.call(OPS[0], {}); window.acb.call('records.query'"]], 'plugin.yaml': BRIDGE_1 })
  const ui = errors(r.findings, 'ui-op')
  assert.ok(ui.some(f => f.message.includes('「records.request_ok」')), JSON.stringify(ui))
  assert.ok(!ui.some(f => f.message.includes('「records.request」')), JSON.stringify(ui))
})

test('ui-op: a screen running an action that is not via plugin', () => {
  const r = variant({ 'ui/index.js': [["action: 'meeting_held'", "action: 'reopen'"]] })
  assert.ok(errors(r.findings, 'ui-op').some(f => f.message.includes('reopen')))
})

test('ui-op: an approval for an operation not open to screens', () => {
  const r = variant({ 'ui/deal.js': [["operation: 'update_deal'", "operation: 'refresh_deal'"]] })
  assert.ok(errors(r.findings, 'ui-op').some(f => f.message.includes('refresh_deal')))
})

test('ui-op: a query of a type that is not the plugin\'s', () => {
  const r = variant({ 'ui/index.js': [["{ type: 'deal'", "{ type: 'meeting'"]] })
  assert.ok(errors(r.findings, 'ui-op').some(f => f.message.includes('meeting')))
})

test('ui-network: fetch and an outside script', () => {
  const r = variant({
    'ui/index.js': [['async function load() {', "async function load() {\n  await fetch('/api/records')"]],
    'ui/index.html': [['<script src="./index.js"></script>', '<script src="./index.js"></script>\n<script src="https://cdn.example.com/x.js"></script>']],
  })
  const found = errors(r.findings, 'ui-network')
  assert.ok(found.some(f => f.where.startsWith('ui/index.js')))
  assert.ok(found.some(f => f.where.startsWith('ui/index.html')))
})

/** The sample with this code in its screen. */
const withCode = (code: string) => variant({ 'ui/index.js': [['async function load() {', `${code}\nasync function load() {`]] })

test('ui-op: 画面から記録を作る呼び出しは、hands に作り方が無ければ、断られる前に書き方と一緒に言う', () => {
  const found = (r: ReturnType<typeof variant>) => errors(r.findings, 'ui-op').filter(f => f.message.includes('hands.bridge')).length
  const making = (type: string) => `const make = type => acb.call('records.create', { type${type}, title: 'x', requestId: 'r' })`
  assert.equal(found(withCode(making(": 'deal'"))), 1)
  assert.equal(found(withCode(making(''))), 1)
  const handed = (code: string) => variant({ 'ui/index.js': [['async function load() {', `${code}\nasync function load() {`]], 'plugin.yaml': [[/^ui:/m, 'hands:\n  bridge:\n    deal: { create: { fields: [assignee], place: company } }\nui:']] })
  assert.equal(found(handed(making(": 'deal'"))), 0)
  assert.equal(found(handed(making(''))), 0)
  assert.equal(found(handed(making(": 'customer'"))), 1)
})

test('ui-names: 一番外側で、ブラウザの決まった名前や、先に読んだファイルの名前を作ると、画面が白くなる前に言う', () => {
  const at = (r: ReturnType<typeof variant>) => errors(r.findings, 'ui-names').map(f => [f.where, /「(\w+)」/.exec(f.message)?.[1]])
  // The sample's own screens, and the kit's parts they load, clash nowhere.
  assert.deepEqual(at(variant({})), [])
  for (const code of ['const top = 1', 'function top() {}', 'let a = 1, top = 2', 'const { left, top } = {}', 'class top {}']) {
    const line = readFileSync(join(SAMPLE_DIR, 'ui', 'index.js'), 'utf8').split('\n').findIndex(l => l.startsWith('async function load() {')) + 1
    assert.deepEqual(at(withCode(code)), [[`ui/index.js:${line}`, 'top']], code)
  }
  assert.deepEqual(at(withCode('const location = 1')).map(x => x[1]), ['location'])
  // Inside a function, a member, a word or a comment is not the page's top level; a name the window lets a script take is fine.
  for (const code of ['function a() { const top = 1; return top }', '{ const top = 1; void top }', 'const box = { top: 1 }', "const say = 'const top = 1' // const top", 'const name = 1', 'var top = 1', 'const { top: above } = {}']) assert.deepEqual(at(withCode(code)), [], code)

  const page = (tags: string) => variant({ 'ui/a.js': 'const rows = 1\n', 'ui/b.js': '\nconst rows = 2\n', 'ui/two.html': `<!doctype html>${tags}` })
  assert.deepEqual(at(page('<script src="./a.js"></script><script defer src=./b.js></script>')), [['ui/b.js:2', 'rows']])
  // A module has a top level of its own, and a script left out in a comment is not loaded.
  assert.deepEqual(at(page('<script src="./a.js"></script><script type="module" src="./b.js"></script><!-- <script src="./b.js"></script> -->')), [])
})

test('ui-silent: 印刷・保存・確かめの窓は、画面の中で何も起きないので、代わりのやり方と一緒に直すところになる', () => {
  for (const [code, says] of [
    ['window.print()', '印刷'], ["b.addEventListener('click', window.print)", '印刷'], ['const p = () => print()', '印刷'],
    ["if (confirm('消しますか')) load()", '<dialog>'], ["window.alert('済みました')", '<dialog>'], ["const v = prompt('名前')", '<dialog>'],
    ["a.download = 'x.csv'", 'コピー'], ["a.setAttribute('download', 'x.csv')", 'コピー'], ['a.href = URL.createObjectURL(file)', 'コピー'],
  ]) {
    const found = errors(withCode(code).findings, 'ui-silent')
    assert.equal(found.length, 1, code)
    assert.match(found[0].where, /^ui\/index\.js:\d+$/)
    assert.ok(found[0].message.includes(says), `${code}: ${found[0].message}`)
  }
  const html = variant({ 'ui/index.html': [['</body>', '<a href="./x.csv" download>保存</a></body>']] })
  assert.equal(errors(html.findings, 'ui-silent').length, 1)
})

test('ui-silent: 自分で作った confirm、ほかの物の confirm、文の中の言葉、読むだけの download は言わない', () => {
  for (const code of [
    'function confirm(text) { return text }\nconfirm(1)', 'const { confirm } = window.parts || {}\nif (confirm) confirm(1)', 'const o = { confirm() { return 1 } }\no.confirm(1)',
    "const say = 'window.print() と confirm(1) は使えません'", '// window.print()', 'const fingerprint = x => x\nfingerprint(1)', "if (a.download === 'x') load()",
  ]) assert.deepEqual(withCode(code).findings.filter(f => f.rule === 'ui-silent'), [], code)
})

test('ui-silent: 関数の中や引数に同じ名前がある時は、どちらか決められないので知らせるだけにする', () => {
  for (const code of ["async function ask(confirm) { return confirm('x') }", "function a() {\n  const confirm = () => 1\n  return confirm\n}\nconst b = () => confirm('x')"]) {
    assert.deepEqual(withCode(code).findings.filter(f => f.rule === 'ui-silent').map(f => f.severity), ['info'], code)
  }
})

test('ui-silent: 同梱のライブラリの中の呼び出しは、知らせるだけで直すところにしない', () => {
  const at = (path: string, code: string) => variant({ [path]: code }).findings.filter(f => f.rule === 'ui-silent').map(f => [f.severity, f.where])
  assert.deepEqual(at('ui/chart.min.js', 'x.download = 1'), [['info', 'ui/chart.min.js:1']])
  assert.deepEqual(at('ui/chart.js', '/*! Chart 4 | MIT */\nx.download = 1'), [['info', 'ui/chart.js:2']])
  assert.deepEqual(at('ui/print.js', 'window.print()'), [['error', 'ui/print.js:1']])
  // Minified with no name saying so; the FDE's own line in the same file is still theirs.
  assert.deepEqual(at('ui/all.js', `${'var a=1;'.repeat(200)}window.print()\nwindow.print()`), [['error', 'ui/all.js:2'], ['info', 'ui/all.js:1']])
})

test('sample-data: a record in a state its type does not have', () => {
  const r = variant({}, d => { (d.records as Array<Record<string, unknown>>)[2].state = 'archived' })
  assert.ok(errors(r.findings, 'sample-data').length > 0)
})

test('uiCalls reads literal ops and names a dynamic one', () => {
  const calls = uiCalls('ui/a.js', "acb.call('records.get', { recordId })\nacb.call(op, {})")
  assert.equal(calls[0].op, 'records.get')
  assert.equal(calls[1].op, null)
})

test('the kit sample passes --strict (no warning either): the plugin-repo CI starts green', () => {
  const r = checkFolder(SAMPLE_DIR, SAMPLE_DATA)
  assert.deepEqual(r.findings.filter(f => f.severity !== 'info'), [])
})

test('dead-end: a loop of states nothing enters from the start is unreachable', () => {
  const r = variant({ 'types/deal.md': [
    ['states: [open, after_meeting, won, lost]', 'states: [open, after_meeting, won, lost, parked, waiting]'],
    [/^ {2}reopen:/m, '  park:                 { label: 寝かせる, from: [waiting], to: parked, who: [assignee] }\n  unpark:               { label: 起こす, from: [parked], to: waiting, who: [assignee] }\n  reopen:'],
  ] })
  const w = warnings(r.findings, 'dead-end').map(f => f.where)
  assert.ok(w.some(x => x.endsWith('parked')) && w.some(x => x.endsWith('waiting')), JSON.stringify(w))
})

test('ai-turn-no-human: a person action that does not move the record on does not count', () => {
  const r = variant({ 'types/deal.md': [[/^ {2}take_back:.*$/m, '  take_back:            { label: 自分で反映する, from: [after_meeting], who: [assignee], args: { next_step: text }, via: [screen, plugin] }']] })
  assert.ok(errors(r.findings, 'ai-turn-no-human').some(f => f.where.includes('after_meeting')))
})

test('ui-network / ui-op: comments are not code, quoted keys and refused query keys are read', () => {
  const r = variant({ 'ui/index.js': [
    ['async function load() {', "// fetch() is not used here; acb.call('records.delete') neither\nasync function load() {"],
    ["action: 'meeting_held'", '"action":"reopen"'],
    ["{ type: 'deal', state", "{ type: 'deal', implements: 'bundle', state"],
  ] })
  assert.deepEqual(errors(r.findings, 'ui-network'), [])
  const ops = errors(r.findings, 'ui-op').map(f => f.message)
  assert.ok(!ops.some(m => m.includes('records.delete')))
  assert.ok(ops.some(m => m.includes('reopen')))
  assert.ok(ops.some(m => m.includes('implements')))
})

test('sample-data: a record section with no record of its type, and roles not written as a list', () => {
  const r = variant({}, d => {
    d.records = (d.records as Array<{ type: string }>).filter(x => x.type !== 'deal')
    d.roles = { sales_manager: 'u-ogawa' }
  })
  const msgs = errors(r.findings, 'sample-data').map(f => f.message)
  assert.ok(msgs.some(m => m.includes('案件の進み')))
  assert.ok(msgs.some(m => m.includes('sales_manager')))
})

test('procedure-tool and waiting-states: a version folder is checked for them too', () => {
  const r = variant({
    'steps/reflect-meeting.md': [[/$/, '\n`mail_draft_create` で下書きする\n']],
    'types/deal.md': [[/^(  [a-z_]+: \{ label: [^\n]*?), who:/m, '$1, approval: prior, who:']],
  })
  assert.equal(errors(r.findings, 'procedure-tool').length, 1, JSON.stringify(r.findings))
  assert.equal(warnings(r.findings, 'prior-on-action').length, 1, JSON.stringify(r.findings))
})

test('asked-ai-judges: ai_on_request on a judgement, a hand-over or news to others is a warning; on the member\'s own step it is not', () => {
  const type = (action: string) => `---
label: 申請
version: 1
implements: [work]
storage: server
fields:
  requested_by: { label: 頼んだ人, kind: person, source: server }
  assignee: { label: 担当, kind: person, source: server }
  next_actor: { label: 次の番, kind: person, source: server }
  waiting_on: { label: 待っているもの, kind: text, source: server }
  due: { label: 期限, kind: date, source: server }
  amount: { label: 数, kind: number, source: server }
states: [open, closed]
initial: open
final: [closed]
actions:
  finish: { label: 済ませる, from: [open], to: closed, who: [assignee, requested_by], ${action} }
---
`
  const said = (action: string) => {
    const t = parseTypeFile('ask', type(action))
    if (!t.ok) throw new Error(t.errors.join('\n'))
    return askedAiFindings({ ask: t.definition })
  }
  const asks = 'ai_on_request: [assignee]'
  // The member's own step: their own turn next, themself told, a plain number.
  assert.deepEqual(said(`${asks}, hand_to: assignee, notify: assignee, args: { amount: number }`), [])
  for (const [more, word] of [['decision: true', 'decision'], ['approval: prior', 'prior'], ['hand_to: requested_by', '「頼んだ人」'], ['notify: requested_by', '「頼んだ人」']]) {
    const found = said(`${asks}, ${more}`)
    assert.deepEqual(found.map(f => [f.rule, f.severity, f.where]), [['asked-ai-judges', 'warning', 'types/ask.md: finish']], more)
    assert.ok(found[0].message.includes(word), found[0].message)
    // Without `ai_on_request` the AI never runs it: nothing to say.
    assert.deepEqual(said(more), [], more)
  }
  // Two who may ask: the other one is someone else.
  assert.equal(said('ai_on_request: [assignee, requested_by], hand_to: assignee').length, 1)
  assert.equal(said('ai_on_request: [assignee, requested_by], notify: assignee').length, 1)
  // And the check itself says it.
  const r = variant({ 'types/deal.md': [[/^(  [a-z_]+: +\{ label: [^\n]*?)who: \[assignee\],/m, '$1who: [assignee], ai_on_request: [assignee], decision: true,']] })
  assert.equal(warnings(r.findings, 'asked-ai-judges').length, 1, JSON.stringify(r.findings))
})

test('asked-ai-left-out: a person\'s ordinary step without ai_on_request is mentioned; a judgement, a hand-over, the AI\'s own or a role\'s is not', () => {
  const said = (who: string, more = '') => {
    const t = parseTypeFile('ask', `---\nlabel: 頼みごと\nversion: 1\nstorage: server\nfields:\n  assignee: { label: 担当, kind: person, source: server }\n  asker: { label: 頼んだ人, kind: person, source: server }\nstates: [open, closed]\ninitial: open\nfinal: [closed]\nactions:\n  finish: { label: 済ませる, from: [open], to: closed, who: ${who}${more} }\n---\n`)
    if (!t.ok) throw new Error(t.errors.join('\n'))
    return askedAiFindings({ ask: t.definition }).map(f => [f.rule, f.severity, f.where])
  }
  assert.deepEqual(said('[assignee, admin]'), [['asked-ai-left-out', 'info', 'types/ask.md: actions']])
  for (const [who, more] of [['[assignee]', ', ai_on_request: [assignee]'], ['[assignee]', ', decision: true'], ['[assignee]', ', approval: prior'], ['[assignee]', ', notify: asker'], ['[assignee, ai]', ''], ['[admin]', ''], ['[assignee]', ', via: [plugin]']]) {
    assert.deepEqual(said(who, more), [], who + more)
  }
})

test('sheet-words: a choice copied into a company spreadsheet that two options show as the same word', () => {
  const sheet: [RegExp, string] = [/$/, '\nsheets:\n  forecast: { label: 係数表, type: deal, fields: [confidence] }\n']
  const of = (labels: string, withSheet = true) => variant({ ...(withSheet ? { 'plugin.yaml': [sheet] } : {}), 'types/deal.md': [[/(confidence: \{[^\n]*option_labels: \{)[^}]*/, `$1 ${labels} `]] })
  assert.deepEqual(warnings(of('a: 高, b: 中, c: 低').findings, 'sheet-words'), [])
  const twice = of('a: 高, b: 高, c: 低')
  assert.deepEqual(warnings(twice.findings, 'sheet-words').map(f => f.where), ['types/deal.md: fields.confidence'])
  assert.match(warnings(twice.findings, 'sheet-words')[0].message, /「a」と「b」/)
  assert.deepEqual(errors(twice.findings, 'package'), [])
  // One option's word is another's value: told apart while that other has a word of its own, not when it is shown as its value.
  assert.deepEqual(warnings(of('a: b, b: 中, c: 低').findings, 'sheet-words'), [])
  assert.match(warnings(of('a: b, c: 低').findings, 'sheet-words')[0].message, /「a」と「b」/)
  // Not copied into a sheet: nothing to tell apart.
  assert.deepEqual(warnings(of('a: 高, b: 高, c: 低', false).findings, 'sheet-words'), [])
})

test('open-create: a field or a first state only a role may give later, which anyone may give when making the record', () => {
  const role: [string, string] = ['who: [assignee], args: { confidence: choice }', 'who: [role:sales_manager, dept_manager], args: { confidence: choice }']
  const at = (r: { findings: Finding[] }) => warnings(r.findings, 'open-create').map(f => f.where)
  const open = variant({ 'types/deal.md': [role] })
  assert.deepEqual(at(open), ['types/deal.md: fields'])
  assert.match(warnings(open.findings, 'open-create')[0].message, /confidence.*on_create: refuse/)
  // Marked, or also set by the person whose record it is: nothing to say.
  assert.deepEqual(at(variant({ 'types/deal.md': [role, [/(confidence: *\{[^\n]*source: server)/, '$1, on_create: refuse']] })), [])
  assert.deepEqual(at(variant({ 'types/deal.md': [[role[0], role[1].replace('dept_manager', 'assignee')]] })), [])
  assert.deepEqual(at(variant({ 'types/deal.md': [[role[0], `${role[1]}, ok_from: [assignee]`]] })), [])
  // Only the people who may give it later may make the record (`create_who`): nothing to say; anyone else among the makers: said.
  assert.deepEqual(at(variant({ 'types/deal.md': [role, ['initial: open\n', 'initial: open\ncreate_who: [role:sales_manager]\n']] })), [])
  assert.deepEqual(at(variant({ 'types/deal.md': [role, ['initial: open\n', 'initial: open\ncreate_who: [anyone]\n']] })), ['types/deal.md: fields'])
  // A state only the manager moves it to, offered as a first state.
  const won = variant({ 'types/deal.md': [['initial: open\n', 'initial: open\ncreate_states: [after_meeting]\n'], ["to: after_meeting, who: [assignee, ai]", 'to: after_meeting, who: [role:sales_manager]']] })
  assert.ok(at(won).includes('types/deal.md: create_states'), JSON.stringify(won.findings))
})

test('package: a screen\'s create may not name a field that is not given at creation', () => {
  const r = variant({
    'types/deal.md': [[/(confidence: *\{[^\n]*source: server)/, '$1, on_create: refuse']],
    'plugin.yaml': [['\nui:\n', '\nhands:\n  bridge:\n    deal: { create: { fields: [confidence], place: company } }\n\nui:\n']],
  })
  assert.ok(errors(r.findings, 'package').some(f => f.message.includes('on_create')), JSON.stringify(r.findings))
})

const HIGH_NEEDS = (need: string): [string, string] => ['actions:\n', `rules:\n  high_first: { when: { confidence: b }, need: ${need}, say: 確度を上げるには、足りない欄を入れてください }\nactions:\n`]

test('type-rule: 決まりの書き間違いは本体の検査が断り、正しければ何も言わない', () => {
  const wrong = variant({ 'types/deal.md': [HIGH_NEEDS('{ budget: true }')] })
  assert.match(errors(wrong.findings, 'package').map(f => f.message).join(), /決まり「high_first」の need の「budget」は、この型の欄/)
  const right = variant({ 'types/deal.md': [HIGH_NEEDS('{ close_date: { filled: true } }')] })
  assert.deepEqual(right.findings.filter(f => f.severity === 'error'), [])
  assert.deepEqual(warnings(right.findings, 'type-rule'), [])
})

test('type-rule: who_unless の欄が空のまま押せる所を知らせる。必ず入れる操作を通った後の状態と、who_unless の無い型には言わない', () => {
  const said = (sent: string, extra = '') => {
    const r = parseTypeFile('ask', `---
label: 聞く
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  owner: { label: 担当, kind: person, source: server }
  clear: { label: 決められるか, kind: choice, source: server, options: [not_yet, ok] }
states: [open, waiting, calling, done]
initial: open
final: [done]
actions:
  sent: { label: 送った, from: [open], to: waiting, who: [owner], ${sent} }
  call: { label: 電話する, from: [waiting], to: calling, who: [owner] }
  back: { label: 戻る, from: [calling], to: waiting, who: [owner] }
${extra}  settle: { label: 決める, from: [waiting], to: done, who: [owner], who_unless: { owner: { clear: not_yet } } }
---
`)
    assert.ok(r.ok, JSON.stringify(r))
    return emptyGuards(r.definition)
  }
  const open = [{ action: 'settle', field: 'clear', states: ['waiting'] }]
  assert.deepEqual(said('note: optional'), open)
  assert.deepEqual(said('args: { clear: choice }, optional: [clear]'), open)
  // Asked for on the way in: never empty there, nor after going round by 「電話する」.
  assert.deepEqual(said('args: { clear: choice }'), [])
  // One way in that does not ask is enough.
  assert.deepEqual(said('args: { clear: choice }', '  skip: { label: 飛ばす, from: [open], to: calling, who: [owner] }\n'), open)

  const { findings } = checkFolder(BUYING_DIR)
  const told = findings.filter(f => f.where === 'types/purchase.md: actions.proceed.who_unless')
  assert.deepEqual(told.map(f => [f.rule, f.severity]), [['type-rule', 'info']])
  assert.match(told[0].message, /「OK の要否」（level）は、「金額を確かめる」 でまだ空のことがあります/)
  assert.deepEqual(checkFolder(SAMPLE_DIR, SAMPLE_DATA).findings.filter(f => f.where.includes('who_unless')), [])
})

test('seen-number: seen_on_site without the number\'s heading is only told, never stopped', () => {
  const of = (keyHeading: string) => {
    const r = parseTypeFile('request', `---
label: 申請
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  no: { label: 番号, kind: text, source: server }
  url: { label: ページ, kind: text, source: server }
  looked_at: { label: 見た日時, kind: datetime, source: server, on_create: refuse }
  seen: { label: 申請の状態, kind: choice, source: server, on_create: refuse, options: [done], seen_on_site: { key: no, page: url, at: looked_at, action: looked, words: { done: [承認済み] }, state_heading: [状態]${keyHeading} } }
states: [open]
actions:
  looked: { label: 見た, who: [anyone, ai], args: { seen: choice, looked_at: datetime } }
---
`)
    assert.ok(r.ok, JSON.stringify(r))
    return seenNumberFindings({ request: r.definition })
  }
  assert.deepEqual(of(', key_heading: [申請番号]'), [])
  assert.deepEqual(of('').map(f => [f.severity, f.where]), [['info', 'types/request.md: fields.seen']])
})

test('compute-record: a function answering with a record it does not read is told before it runs; a text, a type it reads or another name is not', () => {
  const of = (reads: string, item: string) => variant({
    'plugin.yaml': [[/^compute:\n/m, `compute:\n  pick:\n    label: 拾う\n    input: {}\n    output:\n      found: { kind: list, of: { ${item} } }\n${reads}    function: functions/pick.js\n`]],
    'functions/pick.js': 'function compute(input, rows) { return { found: [] } }\n',
  }).findings
  assert.deepEqual(errors(of('', 'who: record'), 'compute-record').map(f => f.where), ['plugin.yaml: compute.pick.output.found'])
  assert.deepEqual(warnings(of('    reads: [deal]\n', 'customer: record, deal: record'), 'compute-record').map(f => f.where), ['plugin.yaml: compute.pick.output.found.customer'])
  // A shorter name of the type it does not read.
  const short = { ...checkFolder(SAMPLE_DIR).manifest!, types: ['sales_order', 'deal'], compute: { pick: { label: '拾う', input: {}, reads: ['deal'], output: { found: { kind: 'list' as const, of: { order: 'record' as const } } }, rule: { kind: 'function' as const, file: 'functions/pick.js' } } } }
  assert.match(computeRecordFindings(short)[0].message, /型「sales_order」/)
  for (const item of ['deal: record', 'customer: text', 'line: record']) {
    assert.deepEqual(of('    reads: [deal]\n', item).filter(f => f.rule === 'compute-record' || f.rule === 'package'), [], item)
  }
})
