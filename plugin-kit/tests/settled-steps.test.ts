/**
 * A step started once all that belongs to a record is over, in the kit: what the practice company begins, and when, on two
 * works that have nothing in common — the quotes sample, and the checks before a shop opens (the server's own fixture).
 * Compared with the server's: server/tests/integration/step-settled.test.ts plays the same turns on the real one.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { loadPlugin } from '../src/load'
import { startPreviewServer } from '../src/preview-server'

const KIT = resolve(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'acb-settled-'))
after(() => rmSync(root, { recursive: true, force: true }))
cpSync(join(KIT, '../server/tests/fixtures/plugins-settled/settled-opening'), join(root, 'settled-opening@1.0.0'), { recursive: true })
const opening = join(root, 'opening.json')
writeFileSync(opening, JSON.stringify({
  today: '2026-12-22', viewer: 'u-mori', people: [{ id: 'u-mori', name: '森（見本）', role: 'member' }, { id: 'u-ueda', name: '上田（見本）', role: 'member' }],
  records: [
    { id: 'opening-000001', type: 'opening', title: '1月5日の開店', state: 'checking', fields: { assignee: 'u-mori' } },
    { id: 'opening-000002', type: 'opening', title: '何も登録していない日', state: 'checking', fields: { assignee: 'u-mori' } },
    ...['入口', '調理場', '倉庫'].map((title, i) => ({ id: `corner_check-00000${i + 1}`, type: 'corner_check', title, state: i ? 'open' : 'passed', fields: { opening_day: 'opening-000001', assignee: i === 1 ? 'u-ueda' : 'u-mori' } })),
  ],
}))
const WORKS = [
  { name: '相見積もり', dir: join(KIT, 'sample-quotes/sample-quotes@0.1.0'), data: join(KIT, 'sample-quotes/sample-quotes.sample.json'), parent: 'request-000001', left: ['quote-000003', 'quote-000004'], over: ['decline', 'give_up'], count: 4 },
  { name: '開店前の点検', dir: join(root, 'settled-opening@1.0.0'), data: opening, parent: 'opening-000001', left: ['corner_check-000002', 'corner_check-000003'], over: ['repair', 'skip'], count: 3 },
]

for (const { name, dir, data, parent, left, over, count } of WORKS) {
  test(`${name}: 最後の1件が済んだ時に、担当の AI が1回だけ始める。残りがある間と、1件も登録していない物は始まらない`, async () => {
    const w = loadPlugin(dir, data).world
    const act = async (id: string, action: string) => {
      const by = w.memberOf(String((w.data.records.find(r => r.id === id)?.fields ?? {}).assignee))!
      const r = w.get(by, id); assert.ok(r.ok)
      const done = await w.act(by, { kind: 'human' }, id, action, { expectedVersion: r.value.record.version })
      assert.ok(done.ok, JSON.stringify(done))
    }
    await act(left[0], over[0])
    assert.deepEqual(w.begun(), [])
    await act(left[1], over[1])
    assert.deepEqual(w.begun().map(b => [b.recordId, b.userId, b.count]), [[parent, 'u-mori', count]])
    assert.equal(w.begun().length, 1)
  })
}

test('下見の右側に出る: 画面で最後の1件を済ませた、その後に', async () => {
  const s = await startPreviewServer(loadPlugin(WORKS[0].dir, WORKS[0].data))
  try {
    const begun = async () => ((await (await fetch(`${s.url}/__kit/time`)).json()) as { begun: Array<{ label: string }> }).begun.map(b => b.label)
    const m = s.world.memberOf('u-mori')!
    assert.deepEqual(await begun(), [])
    for (const id of WORKS[0].left) assert.ok((await s.world.act(m, { kind: 'human' }, id, 'give_up', { expectedVersion: 1 })).ok)
    assert.deepEqual(await begun(), ['見積もりを比べる'])
  } finally { await s.close() }
})

test('check: 待つ状態に人が戻せない型と、結果を担当が自分で書けない型に注意を出す', () => {
  const dir = join(root, 'check', 'settled-opening@1.0.0')
  const said = (...edits: Array<[string, string]>) => {
    cpSync(join(root, 'settled-opening@1.0.0'), dir, { recursive: true })
    const type = join(dir, 'types/opening.md')
    for (const [from, to] of edits) { const text = readFileSync(type, 'utf8'); assert.ok(text.includes(from), from); writeFileSync(type, text.replace(from, to)) }
    return checkFolder(dir, opening).findings.filter(f => f.where.startsWith('plugin.yaml: steps.')).map(f => [f.rule, f.severity, f.message.includes('やり直せません'), f.message.includes('自分で進められません')])
  }
  assert.deepEqual(said(), [])
  // Taken away, or left to the AI alone: a record is never brought back to wait by a person.
  assert.deepEqual(said(['from: [opened], to: checking, who: [assignee]', 'from: [opened], to: checking, who: [ai]']), [['dead-end', 'warning', true, false]])
  assert.deepEqual(said(['from: [opened], to: checking', 'from: [checking], to: checking']), [['dead-end', 'warning', true, false]])
  assert.deepEqual(said(['to: null, who: [assignee, ai]', 'to: null, who: [ai]']), [['dead-end', 'warning', false, true]])
})

test('待つ間に担当が自分でまとめた時は、AI は始めない', async () => {
  const w = loadPlugin(WORKS[1].dir, WORKS[1].data).world
  const act = async (by: string, id: string, action: string, args = {}) => {
    const done = await w.act(w.memberOf(by)!, { kind: 'human' }, id, action, { expectedVersion: 1, args })
    assert.ok(done.ok, JSON.stringify(done))
  }
  await act('u-mori', 'opening-000001', 'note_repairs', { repairs: '入口の電球' })
  await act('u-ueda', 'corner_check-000002', 'pass')
  await act('u-mori', 'corner_check-000003', 'pass')
  assert.deepEqual(w.begun(), [])
})
