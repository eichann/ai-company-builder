/**
 * `acb-kit go-live`: the list of what is done, and by whom, before a business plugin is used for real. Guards: a sample
 * host or a sample connector is never offered for production (the item is "record / replace first"); a real site gets
 * the setting, its level (deleting when a target deletes), the people, the PC and its Skill's approval with every target;
 * a connector's key goes through 「API キー」 first; every company step is an owner's or an admin's. When the steps say which
 * browser procedures they use (`browser_skills`), the Skills given are exactly those, each approval says its steps, and a
 * Skill name given twice is refused (the company could not tell them apart). Last, the person who uses each real procedure
 * asks for its 事前テスト (run up to its first write, nothing sent); a sample site's never.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { goLiveList, isSampleHost, skillNameOf } from '../src/go-live'

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), '..', 'sample')
const MANIFEST = readFileSync(join(SAMPLE, 'sample-corporate-sales@0.1.0', 'plugin.yaml'), 'utf8')
const REAL = MANIFEST.replace(/sample-hub/g, 'crm-hub')
const skill = (domain: string, method = 'POST', fields = '{ kind: ringi }') => `domain: ${domain}\nwrites:\n  - method: ${method}\n    path: /requests/submit\n    max: 1\n    fields: ${fields}\n`
const whats = (r: ReturnType<typeof goLiveList>) => (r.ok ? r.items.map(i => `${i.who}|${i.what}|${i.details.join('/')}`) : [])

test('a real site: setting, level, people, PC and the Skill\'s approval, all an owner\'s or an admin\'s but the PC\'s request', () => {
  const r = goLiveList(REAL, [{ name: 'ringi', text: skill('ringi.acme-corp.co.jp') }, { name: 'credit', text: skill('ringi.acme-corp.co.jp', 'DELETE') }])
  assert.ok(r.ok)
  const lines = whats(r)
  assert.equal(lines.filter(l => /ringi\.acme-corp\.co\.jp/.test(l)).length, 1, lines.join('\n'))
  assert.ok(lines.some(l => /^オーナーか管理者\|「詳しい設定 › AI の安全 › ブラウザ操作」を「使う」に.*ringi\.acme-corp\.co\.jp：段階は「消してよい」/.test(l)))
  assert.ok(lines.some(l => /^オーナーか管理者\|「ブラウザ操作を使える人」/.test(l)))
  assert.ok(lines.some(l => /^使う人\|.*PC/.test(l)))
  // The login is the person's own and, outside the sandbox's 囲う, gone when the app closes: said before it surprises them.
  assert.ok(lines.some(l => /^使う人\|.*PC.*［開いてログインする］.*ACB を閉じると切れます。会社の「AI の囲い」が「囲う」の設定なら残ります/.test(l)), lines.join('\n'))
  const approvals = r.items.filter(i => /Skill の承認/.test(i.what))
  assert.deepEqual(approvals.map(a => [a.who, a.details.length]), [['オーナーか管理者', 1], ['オーナーか管理者', 1]])
  assert.match(approvals[0].what, /Skill「ringi」/)
  // The FDE's (an owner's or admin's) own push is the approval: nothing more to press then; only someone else's push waits.
  assert.match(approvals[0].what, /オーナーか管理者が会社のフォルダに入れると、その時点で承認されます.*ほかの人が入れたときだけ/)
  // A Skill pushed before its site is registered cannot be used: the item says to register the site first.
  assert.match(approvals[0].what, /サイトの登録（上の項目）が済んでから入れます/)
  const register = lines.findIndex(l => /^オーナーか管理者\|「詳しい設定 › AI の安全 › ブラウザ操作」を「使う」に/.test(l))
  assert.ok(register >= 0 && register < lines.findIndex(l => /Skill の承認/.test(l)), lines.join('\n'))
  assert.ok(lines.some(l => /^オーナーか管理者\|「つなぎ先」で、「crm-hub」.*［鍵を登録する］/.test(l)))
  // The last check, after the approvals: the person who uses it runs each procedure up to its first write, nothing sent.
  const trial = lines.findIndex(l => /^使う人\|承認のあと、相談の AI に「Skill「ringi」「credit」を事前テストして」.*サイトには何も送りません/.test(l))
  assert.ok(trial > Math.max(...lines.map((l, i) => (/Skill の承認/.test(l) ? i : -1))), lines.join('\n'))
})

test('a sample site or connector is never offered for production: record or replace first', () => {
  for (const host of ['ringi.acb-twin.test', 'shop.example', 'shop.invalid', 'ringi.example.com', 'a.example.org', 'x.local']) assert.equal(isSampleHost(host), true, host)
  const r = goLiveList(MANIFEST, [{ name: 'ringi', text: skill('ringi.acb-twin.test') }])
  assert.ok(r.ok)
  const lines = whats(r)
  assert.equal(lines.some(l => /acb-twin/.test(l)), false)
  assert.equal(lines.some(l => /Skill の承認|事前テスト/.test(l)), false)
  assert.ok(lines.some(l => /^FDE と業務を知っている人\|見本のサイト.*本物のサイトで1回記録/.test(l)))
  assert.ok(lines.some(l => /^FDE と業務を知っている人\|つなぎ先「sample-hub」はキットの見本/.test(l)))
  assert.equal(lines.some(l => /鍵を登録する/.test(l)), false)
})

test('a broken browser.yaml or a connector\'s own folder gives problems, no list; a Skill is named by its folder', () => {
  assert.equal(goLiveList(MANIFEST, [{ name: 'x', text: 'domain: [' }]).ok, false)
  const connector = goLiveList(readFileSync(join(SAMPLE, 'connectors', 'sample-hub@0.1.0', 'plugin.yaml'), 'utf8'), [])
  assert.ok(!connector.ok && /つなぎ先のプラグインではなく/.test(connector.problems.join()))
  assert.equal(skillNameOf('.claude/skills/ringi/browser.yaml'), 'ringi')
})

test('a deletion by a fixed method override needs the level 「消してよい」 too', () => {
  const r = goLiveList(REAL, [{ name: 'ringi', text: skill('ringi.acme-corp.co.jp', 'POST', '{ _method: DELETE }') }])
  assert.ok(r.ok, r.ok ? '' : r.problems.join())
  assert.ok(whats(r).some(l => /ringi\.acme-corp\.co\.jp：段階は「消してよい」/.test(l)))
})

test('a step started by a time: an owner or an admin names who runs it, and that person accepts it (else it never runs)', () => {
  const timed = MANIFEST.replace('steps:\n', 'steps:\n  morning_check:\n    label: 朝の確かめ\n    when: { every: day, at: "08:00" }\n    start: ai_turn\n    procedure: { default: steps/reflect-meeting.md, overridable: false }\n    tools: [records]\n    actions: []\n    creates: []\n')
  const r = goLiveList(timed, [])
  assert.ok(r.ok, r.ok ? '' : r.problems.join())
  const lines = whats(r)
  assert.ok(lines.some(l => /^オーナーか管理者\|「業務」の.*「手順」で、自動の仕事「朝の確かめ」（毎日 08:00）を動かす人を1人選びます/.test(l)), lines.join('\n'))
  assert.ok(lines.some(l => /^使う人\|選ばれた人が、ACB の「自分の自動の仕事」で手順「朝の確かめ」を引き受けます/.test(l)))
  // A step started by a record's state needs neither.
  assert.equal(whats(goLiveList(MANIFEST, [])).some(l => /自動の仕事|自動の仕事/.test(l)), false)
})

test('browser_skills: the Skills given are exactly the ones the steps use; one name given twice is refused', () => {
  const uses = (names: string) => REAL.replace('    tools: [records, plugin_operations, files_read, files_write]\n', `    tools: [records, plugin_operations, files_read, files_write]\n    browser_skills: [${names}]\n`)
  const ringi = { name: 'ringi', text: skill('ringi.acme-corp.co.jp') }
  const r = goLiveList(uses('ringi'), [ringi])
  assert.ok(r.ok, r.ok ? '' : r.problems.join())
  assert.match(r.items.find(i => /Skill の承認/.test(i.what))!.what, /Skill「ringi」.*手順「提案書を用意する」で使います/)
  const missing = goLiveList(uses('ringi, credit'), [ringi])
  assert.ok(!missing.ok && /手順「提案書を用意する」が使う Skill「credit」の browser\.yaml も渡してください/.test(missing.problems.join()))
  const extra = goLiveList(uses('ringi'), [ringi, { name: 'credit', text: skill('ringi.acme-corp.co.jp') }])
  assert.ok(!extra.ok && /Skill「credit」は、どの手順も使っていません/.test(extra.problems.join()))
  // A version whose steps say none is read as before; a name twice is refused either way.
  assert.ok(goLiveList(REAL, [ringi, { name: 'credit', text: skill('ringi.acme-corp.co.jp') }]).ok)
  const twice = goLiveList(REAL, [ringi, ringi])
  assert.ok(!twice.ok && /Skill「ringi」が2つ渡されています/.test(twice.problems.join()))
})

test('a sheet the records are copied into: an owner or an admin chooses its file before anything is written', () => {
  const withSheet = `${REAL.trimEnd()}\nsheets:\n  forecast:\n    label: 係数表\n    type: deal\n    fields: [confidence]\n`
  const r = goLiveList(withSheet, [])
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(whats(r).some(l => /^オーナーか管理者\|.*「設定」で、「係数表」を写す表を確かめて［認める］/.test(l)), whats(r).join('\n'))
  assert.ok(!whats(goLiveList(REAL, [])).some(l => /写す表/.test(l)))
})

test('受け入れのケースのうち人に認められていない物があれば、本番の前の一番目に、名前を挙げて「認めてもらう」が出る', () => {
  const r = goLiveList(MANIFEST, [], ['値引きが15%を超えたら部長の承認'])
  assert.ok(r.ok)
  assert.deepEqual(r.items[0], {
    who: 'FDE と業務を知っている人',
    what: '受け入れのケースのうち 1 件が、まだ人に認められていません。FDE が自分の PC で `acb-kit cases approve <版のフォルダ>` を実行し、業務を知っている人に見てもらって認めます。',
    details: ['「値引きが15%を超えたら部長の承認」'],
  })
  assert.ok(goLiveList(MANIFEST, []).ok && !whats(goLiveList(MANIFEST, [])).some(w => w.includes('受け入れのケース')))
})

test('the admin console\'s screens are called by the names they have there', () => {
  const console_ = (file: string) => readFileSync(join(import.meta.dirname, '..', '..', 'admin', 'src', file), 'utf8')
  const screens: Array<[string, string[]]> = [
    ['components/app/app-shell.tsx', ['業務', 'つなぎ先', '詳しい設定']],
    ['components/business/business-detail.tsx', ['設定', '役割', '見られる人', '手順', '読み替え表']],
    ['app/companies/[id]/integrations/connector-detail.tsx', ['鍵と接続']],
  ]
  const timed = REAL.replace('steps:\n', 'steps:\n  morning_check:\n    label: 朝の確かめ\n    when: { every: day, at: "08:00" }\n    start: ai_turn\n    procedure: { default: steps/reflect-meeting.md, overridable: false }\n    tools: [records]\n    actions: []\n    creates: []\n')
  const r = goLiveList(timed, [{ name: 'ringi', text: skill('ringi.acme-corp.co.jp') }])
  if (!r.ok) throw new Error(r.problems.join())
  const said = r.items.flatMap(i => [i.what, ...i.details]).join('\n')
  for (const [file, names] of screens) for (const name of names) {
    assert.match(said, new RegExp(`「${name}[」 ]`), `the list names 「${name}」`)
    assert.match(console_(file), new RegExp(`label: '${name}'`), `${file} has 「${name}」`)
  }
  assert.doesNotMatch(said, /「プラグイン」|「API キー」/)
})
