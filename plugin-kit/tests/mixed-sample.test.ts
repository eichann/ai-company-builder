/**
 * A connector plugin whose sample also has a type kept in ACB only (「次の一手の案」: no outside object is bound to it),
 * on a real test company: the bound types come in by the import, that one is made in ACB, and a record is moved to its
 * sample's state only by what a person can press — with the record and the action named when it cannot be.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { startRealWorld, type RealWorld } from '../src/real/world'

// The AI's `save_draft` comes first and leads to the same state as the person's `write_myself`.
const PLAN = `---
label: 次の一手の案
version: 1
storage: server
fields:
  title:    { label: 案, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
  body:     { label: 中身, kind: long_text, source: server }
links:
  deal: { label: 案件, target: deal, cardinality: one, inverse: plans }
states: [empty, drafted, sent, checked, filed]
state_labels: { empty: まだ, drafted: 案がある, sent: 送った, checked: AI が見た, filed: しまった }
initial: empty
final: [sent, filed]
place_follows: deal
actions:
  save_draft:   { label: 案を書く, from: [empty], to: drafted, who: [ai], args: { body: long_text }, via: [run] }
  write_myself: { label: 自分で書く, from: [empty], to: drafted, who: [assignee], via: [screen, plugin] }
  mark_sent:    { label: 送った, from: [drafted], to: sent, who: [assignee], args: { body: long_text }, via: [screen, plugin] }
  ai_check:     { label: AI が確かめる, from: [drafted], to: checked, who: [ai], via: [run] }
  file_away:    { label: しまう, from: [checked], to: filed, who: [assignee], via: [screen, plugin] }
---
# 次の一手の案
`

const root = mkdtempSync(join(tmpdir(), 'acb-kit-mixed-'))
const dir = join(root, 'sample-corporate-sales@0.1.0')
const data = join(root, 'mixed.sample.json')
let w: RealWorld
before(async () => {
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  cpSync(join(dirname(SAMPLE_DIR), 'connectors'), join(root, 'connectors'), { recursive: true })
  writeFileSync(join(dir, 'types', 'next_plan.md'), PLAN)
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
  writeFileSync(join(dir, 'plugin.yaml'), yaml.replace('types: [deal, customer]', 'types: [deal, customer, next_plan]'))
  const sample = JSON.parse(readFileSync(SAMPLE_DATA, 'utf8'))
  // One title three times: records made in ACB are not found again by their title.
  const plan = (n: number, state: string) => ({ id: `next_plan-00000${n}`, type: 'next_plan', title: '電話のあとの案', state, fields: { assignee: 'u-tamura' }, links: { deal: 'deal-000001' } })
  sample.records.unshift(plan(1, 'drafted'), plan(2, 'sent'), plan(3, 'filed'))
  sample.records.push({ id: 'task-000001', type: 'task', title: '見積もりの数を聞く', state: 'todo', fields: { assignee: 'u-tamura', due: '2027-01-15' } })
  sample.records.find((r: { id: string }) => r.id === 'deal-000001').movedDaysAgo = 30
  writeFileSync(data, JSON.stringify(sample))
  w = await startRealWorld({ pluginDir: dir, fixturePath: data })
}, { timeout: 180_000 })
after(async () => { await w?.close(); rmSync(root, { recursive: true, force: true }) })

const record = async (who: string, id: string) => (await w.as(who)('GET', `/api/companies/${w.companyId}/records/item/${w.recordIds[id]}`)).data?.record
const noteOf = (id: string) => w.notes.find(n => n.startsWith(`${id} `)) ?? ''

test('つなぎ先のある形でも、ACB だけの型の見本は「作る」で入り、取り込んだ記録につながる', async () => {
  assert.equal(Object.keys(w.recordIds).length, 9)
  assert.equal((await record('u-tamura', 'deal-000001'))?.fields.amount, 1200000)
  const linked = await w.as('u-tamura')('POST', `/api/companies/${w.companyId}/records/query`, { type: 'next_plan', link: { name: 'deal', id: w.recordIds['deal-000001'] } })
  assert.equal(linked.data?.total, 3, JSON.stringify(linked.body))
  // It follows its parent's place (`place_follows`): the department the deal was imported into, not the whole company.
  const found = await w.as('u-tamura')('POST', `/api/companies/${w.companyId}/records/find`, { text: '電話のあとの案', today: '2027-01-01' })
  assert.deepEqual(found.data?.hits.map((h: { department: string | null }) => h.department), ['営業部', '営業部', '営業部'], JSON.stringify(found.body))
  // Somebody outside 「見られる人」 sees it no more than the deal.
  assert.equal(await record('u-kato', 'next_plan-000001'), undefined)
})

test('本体の型（やること）の見本も、欄の値ごと入る', async () => {
  const task = await record('u-tamura', 'task-000001')
  assert.deepEqual([task?.fields.assignee, task?.fields.due, task?.state], [w.userIds['u-tamura'], '2027-01-15', 'todo'])
})

test('見本の状態へは人が押せる操作だけで動かす（同じ行き先の AI だけの操作が先に書いてあっても）', async () => {
  assert.equal((await record('u-tamura', 'next_plan-000001'))?.state, 'drafted')
  assert.equal(noteOf('next_plan-000001'), '')
})

test('見本の状態にできない時は止まらず、見本の id・操作の名前・理由を言う', async () => {
  // An action that needs an argument the kit does not make up: the server's own refusal.
  assert.match(noteOf('next_plan-000002'), /見本の状態 sent にできませんでした: 状態 drafted から sent への操作 mark_sent をだれもできませんでした（mark_sent: .+）/)
  // On the way there is a step only the AI makes: that one is named, though a person's action comes last.
  assert.match(noteOf('next_plan-000003'), /filed にできませんでした: .*AI だけ、またはプラグインの画面だけの操作: ai_check$/)
})

test('テスト会社では movedDaysAgo が効かないことを、その記録の id で言う', () => {
  assert.ok(w.notes.some(n => /movedDaysAgo はテスト会社では使えません.*deal-000001$/.test(n)), w.notes.join('\n'))
})

test('テスト会社の置き場は、置いた先のリポジトリの決まりに関係なく git に入らない', () => {
  assert.equal(readFileSync(join(w.home, '.gitignore'), 'utf8'), '*\n')
})
