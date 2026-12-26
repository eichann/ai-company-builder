/**
 * What a connector can do, told to whoever builds a business plugin on it (src/connectors.ts): read from its declaration,
 * with what is missing said, and nothing usable that it does not declare. Two connectors of different shapes, so that no
 * rule here fits only one of them.
 */
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { MAIL_CONTACT, SAMPLE_CONNECTOR_DIR, acbTools, connectorSpec, findConnectors, listLines, specLines } from '../src/connectors'
import { parsePluginManifest } from '../src/contract'
import { createPluginWith } from '../src/create'
import { loadPlugin } from '../src/load'

const home = mkdtempSync(join(tmpdir(), 'acb-kit-connectors-'))
after(() => rmSync(home, { recursive: true, force: true }))
const shelf = join(home, 'shelf')
const PORTAL = join(import.meta.dirname, '../../server/tests/fixtures/plugins/sample-portal')
cpSync(SAMPLE_CONNECTOR_DIR, join(shelf, 'sample-hub@0.1.0'), { recursive: true })
cpSync(PORTAL, join(shelf, 'sample-portal@1.0.0'), { recursive: true })
const { found } = findConnectors(home, 'shelf')
const [hub, portal] = found

test('連携の宣言から、できる事を全部出す（形の違う2つとも）', () => {
  assert.deepEqual(found.map(c => c.id), ['sample-hub', 'sample-portal'])
  for (const c of found) {
    const said = connectorSpec(c.manifest).operations.map(o => o.name).sort()
    assert.deepEqual(said, [...Object.keys(c.manifest.operations), ...Object.keys(c.manifest.searches ?? {}), ...Object.keys(c.manifest.calls ?? {})].sort())
  }
})

test('会社名を直すような、連携に無い事を「できない」と言う', () => {
  const company = connectorSpec(hub.manifest).cannot.find(c => c.object === 'company')!
  assert.ok(company.cannot.includes('直す') && company.imported === 'linked')
  assert.ok(!connectorSpec(hub.manifest).cannot.find(c => c.object === 'deal')!.cannot.includes('直す'))
})

test('人が必ず押すと言うのは、本体が決めている物だけ', () => {
  const notes = (name: string) => connectorSpec(hub.manifest).operations.find(o => o.name === name)!.notes.join()
  assert.match(notes('create_deal'), /必ず人が押す/)
  assert.match(notes('update_deal'), /お金の欄.*必ず人が押す/)
  assert.doesNotMatch(notes('update_deal').replace(/お金の欄[^,]*/, ''), /必ず人が押す/)
  assert.doesNotMatch(notes('log_meeting'), /必ず人が押す/)
})

test('住所と鍵の置き場所は出さない（業務プラグインに写されないように）', () => {
  for (const c of found) assert.doesNotMatch(JSON.stringify(connectorSpec(c.manifest)) + specLines(connectorSpec(c.manifest)).join(), /https?:|authorization|\/crm\/|\/people/i)
})

test('メールの宛先になる物の名前は、本体と同じ', async () => {
  const core = readFileSync(join(import.meta.dirname, '../../server/src/services/plugins/plugin-service-common.ts'), 'utf8')
  assert.equal(/export const CONTACT_OBJECT = '(\w+)'/.exec(core)?.[1], MAIL_CONTACT)
  assert.ok(connectorSpec(hub.manifest).write.some(l => l.trim() === `${MAIL_CONTACT}: {}`))
})

test('見つからない時も、読めない時も、どこを見たかを言う', () => {
  assert.match(listLines(findConnectors(home, 'nowhere')).join('\n'), /見つかりませんでした。\n見た場所: .*nowhere（ありません）/)
  const bad = join(home, 'bad', 'broken@1.0.0')
  cpSync(PORTAL, bad, { recursive: true })
  writeFileSync(join(bad, 'plugin.yaml'), 'id: broken\nsecret-looking-line\n')
  const said = listLines(findConnectors(home, 'bad')).join('\n')
  assert.match(said, /読めませんでした: .*broken@1\.0\.0/)
  assert.doesNotMatch(said, /secret/)
})

test('予定の空きを探す道具は、人が始める手順の側だけに出る', () => {
  const t = acbTools()
  assert.ok(t.asked.some(a => a.startsWith('calendar_free_slots')))
  assert.ok(!t.declared.some(d => d.tools.includes('calendar_free_slots')))
})

test('見本の業務に合う連携では、その連携につないだプラグインができ、連携に無い操作は check も練習用の会社も断る', () => {
  // The same connector under another id and without one operation, as a company's own would be.
  const own = join(home, 'own', 'own-crm@2.1.0')
  cpSync(SAMPLE_CONNECTOR_DIR, own, { recursive: true })
  const yaml = readFileSync(join(own, 'plugin.yaml'), 'utf8').replace(/^id: .*$/m, 'id: own-crm').replace(/^version: .*$/m, 'version: 2.1.0').replace(/^  add_note:\n(?: {4}.*\n)+/m, '').replace(/^  add_note: .*\n/m, '')
  writeFileSync(join(own, 'plugin.yaml'), yaml)
  const into = join(home, 'made')
  const from = findConnectors(home, 'own').found[0]
  assert.equal(from.manifest.operations.add_note, undefined)
  const made = createPluginWith('kit-own', '試し', into, from)
  assert.deepEqual(made.next, [])
  assert.deepEqual(checkFolder(made.dir, made.data).findings.filter(f => f.severity === 'error'), [])
  assert.deepEqual(readdirSync(join(into, 'connectors')), ['own-crm@2.1.0'])
  loadPlugin(made.dir, made.data)

  const plugin = join(made.dir, 'plugin.yaml')
  writeFileSync(plugin, readFileSync(plugin, 'utf8').replace(/^operations:\n/m, 'operations:\n  add_note:\n    who: [assignee]\n'))
  assert.match(checkFolder(made.dir, made.data).findings.find(f => f.rule === 'connector-use')!.message, /add_note.*ありません/)
  assert.throws(() => loadPlugin(made.dir, made.data), /合いません/)
  // Unreadable is not the same as fine.
  writeFileSync(join(into, 'connectors', 'own-crm@2.1.0', 'plugin.yaml'), 'id: [')
  assert.ok(checkFolder(made.dir, made.data).findings.some(f => f.rule === 'connector-use' && f.severity === 'error'))
})

test('形の違う連携では、ACB の中だけの形から始め、宣言どおりの名前で書き足す行を出す', () => {
  const made = createPluginWith('kit-portal', '試し', join(home, 'made2'), portal)
  assert.deepEqual(checkFolder(made.dir, made.data).findings.filter(f => f.severity === 'error'), [])
  for (const name of Object.keys(portal.manifest.calls!)) assert.ok(made.next.some(l => l.includes(`${name}:`)), name)
})

test('一覧が出す書き方は、そのまま本体の決まりを通る（形の違う2つとも）', () => {
  assert.ok(connectorSpec(hub.manifest).write.some(l => /create_deal: .*similar: .*search_deals/.test(l)))
  for (const c of found) {
    const spec = connectorSpec(c.manifest)
    const text = ['id: told', 'label: 試し', 'version: 0.1.0', 'kind: official', ...(spec.contract === 3 ? [] : ['contract: 2']), 'types: [told_item]', ...spec.write.map(l => l.slice(2).replace('<この業務の型>', 'told_item'))].join('\n')
    const read = parsePluginManifest(text)
    // Two objects may not become one type: that alone is the plugin's own to settle.
    assert.deepEqual(read.ok ? [] : read.errors.filter(e => !e.includes('told_item')), [], text)
  }
})

test('写すのは宣言だけ。同じ版で中身の違う連携がもうあれば、黙ってどちらかにしない', () => {
  const src = join(home, 'keyed', 'sample-hub@0.1.0')
  cpSync(SAMPLE_CONNECTOR_DIR, src, { recursive: true })
  writeFileSync(join(src, '.env'), 'KEY=not-a-real-key')
  const into = join(home, 'made4')
  createPluginWith('kit-one', '試し', into, { ...hub, dir: src })
  assert.deepEqual(readdirSync(join(into, 'connectors', 'sample-hub@0.1.0')), ['plugin.yaml'])
  writeFileSync(join(src, 'plugin.yaml'), `${readFileSync(join(src, 'plugin.yaml'), 'utf8')}\n# changed\n`)
  assert.throws(() => createPluginWith('kit-two', '試し', into, { ...hub, dir: src }), /中身の違う連携/)
  assert.deepEqual([existsSync(join(into, 'kit-two@0.1.0')), existsSync(join(into, 'connectors', 'sample-hub@0.1.0'))], [false, true])
})

test('打つ命令のままで、一覧が出て、選んだ連携でプラグインができる', () => {
  const kit = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'bin', 'acb-kit.mjs'), ...args], { cwd: home, encoding: 'utf8' })
  const listed = JSON.parse(kit('connectors', '--connectors', 'shelf', '--json').stdout) as { found: Array<{ id: string }> }
  assert.deepEqual(listed.found.map(c => c.id), ['sample-hub', 'sample-portal'])
  assert.equal(kit('connectors', 'nobody', '--connectors', 'shelf').status, 1)
  const made = kit('create', 'kit-typed', '--with', 'sample-portal', '--connectors', 'shelf', '--label', '試し', '--dir', 'typed')
  assert.equal(made.status, 0, made.stderr)
  assert.ok(existsSync(join(home, 'typed', 'kit-typed@0.1.0', 'plugin.yaml')))
})

test('途中でだめになったら、何も残さない', () => {
  const into = join(home, 'made3')
  assert.throws(() => createPluginWith('kit-gone', '試し', into, { ...hub, dir: join(home, 'not-there') }))
  assert.deepEqual([existsSync(join(into, 'kit-gone@0.1.0')), existsSync(join(into, 'kit-gone.sample.json')), existsSync(join(into, 'connectors', 'sample-hub@0.1.0'))], [false, false, false])
})
