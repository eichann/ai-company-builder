/**
 * A step an answer to a mail starts, in the kit: for which records, and for whom, an answer would begin it — on two works that
 * have nothing in common, the visit sample and the papers missing from an entry (the server's own fixture).
 * The server's own is server/tests/integration/step-reply.test.ts.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { readFlow } from '../src/flow'
import { goLiveList } from '../src/go-live'
import { loadPlugin } from '../src/load'
import { stepReach } from '../src/step-reach'

const KIT = resolve(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'acb-reply-'))
after(() => rmSync(root, { recursive: true, force: true }))
cpSync(join(KIT, '../server/tests/fixtures/plugins-replies/reply-entries'), join(root, 'reply-entries@1.0.0'), { recursive: true })
const entries = join(root, 'entries.json')
writeFileSync(entries, JSON.stringify({
  today: '2026-12-22', viewer: 'u-mori', people: [{ id: 'u-mori', name: '森（見本）', role: 'member' }, { id: 'u-ueda', name: '上田（見本）', role: 'member' }],
  records: [
    { id: 'entry-000001', type: 'entry', title: '見本の応募', state: 'collecting', fields: { assignee: 'u-ueda' } },
    { id: 'entry-000002', type: 'entry', title: '受け付けた応募', state: 'accepted', fields: { assignee: 'u-mori' } },
    { id: 'entry-000003', type: 'entry', title: '担当のいない応募', state: 'collecting', fields: {} },
  ],
}))
const WORKS = [
  { name: '訪問の日決め', dir: join(KIT, 'sample-visit-day/sample-visit-day@0.1.0'), data: join(KIT, 'sample-visit-day/sample-visit-day.sample.json'), step: 'read_day', may: ['visit-000001', 'visit-000002'], first: 'u-mori', never: 'visit-000009' },
  { name: '応募の書類', dir: join(root, 'reply-entries@1.0.0'), data: entries, step: 'answer', may: ['entry-000001'], first: 'u-ueda', never: 'entry-000002' },
]

for (const { name, dir, data, step, may, first, never } of WORKS) {
  test(`${name}: 返信が来ると、その記録の担当の AI が始める。終わった記録と、担当のいない記録では始まらない`, () => {
    const w = loadPlugin(dir, data).world
    assert.deepEqual([w.answerable().map(a => a.recordId), w.begun()], [may, []])
    assert.equal(w.answerCame(step, never), false)
    assert.equal(w.answerCame(step, may[0]), true)
    assert.deepEqual(w.begun().map(b => [b.recordId, b.userId, b.count]), [[may[0], first, undefined]])
    // Each answer is a time of its own.
    assert.equal(w.answerCame(step, may[0]), true)
    assert.equal(w.begun().length, 2)
  })

  test(`${name}: 流れ図・使い始めの一覧・「AI が読む物」が、返信で始まる事と送れない事を言う`, () => {
    assert.match(readFlow(dir).starts.join('\n'), /ACB から送ったメールに、返信が届いた時/)
    const list = goLiveList(readFileSync(join(dir, 'plugin.yaml'), 'utf8'), [])
    assert.ok(list.ok && list.items.some(i => i.details.some(d => d.includes('ACB から送ったメールへの返信だけです'))))
    const [reach] = stepReach(checkFolder(dir, data), data)
    const row = (id: string) => reach.rows.find(r => r.id === id)
    assert.deepEqual([reach.start, row('records.other')?.mark, row('records.seen')?.mark, row('mail') ? /はじめのメールを送った相手だけ/.test(row('mail')!.text) : null], ['reply', 'refused', 'asked', true])
    assert.ok(row('none')?.items?.includes('sites'))
  })
}

test('文の欄を書く操作は、動かす前に check が言う。日付・選ぶ欄だけなら言わない', () => {
  const said = (dir: string, data: string) => checkFolder(dir, data).findings.filter(f => f.rule === 'reply-words').map(f => f.message)
  for (const { dir, data } of WORKS) assert.deepEqual(said(dir, data), [])
  const dir = join(root, 'words', 'reply-entries@1.0.0')
  cpSync(join(root, 'reply-entries@1.0.0'), dir, { recursive: true })
  const type = join(dir, 'types/entry.md')
  writeFileSync(type, readFileSync(type, 'utf8').replace('args: { missing: choice } }', 'args: { missing: choice, purpose: text }, note: required }'))
  const [message, ...more] = said(dir, entries)
  assert.deepEqual(more, [])
  assert.match(message, /「足りない書類を書く」は「目的・メモ」に文を書きます.*返事の下書きに書かせてください/)
})
