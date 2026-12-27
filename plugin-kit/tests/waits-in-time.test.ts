/**
 * Time put on in the practice company (src/world.ts `advanceTo`): what a type's `waits` tell, to whom and once, by the
 * server's own rule. Two unlike works by their declaration alone: the delivery sample, and its copy made an interview.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import vm from 'node:vm'
import { loadPlugin } from '../src/load'
import { startPreviewServer } from '../src/preview-server'
import { clockScript } from '../src/sample-clock'
import { DELIVERY, interviewDate } from './fixtures/interview-date'

const root = mkdtempSync(join(tmpdir(), 'acb-waits-'))
after(() => rmSync(root, { recursive: true, force: true }))
const WORKS = [['納期の確認', DELIVERY, ['取っ手', '塗料']], ['面談の日程確認', interviewDate(root), ['2回目の面談', '条件の面談']]] as const

for (const [name, work, [first, second]] of WORKS) {
  test(`${name}: 営業日が過ぎれば担当に1度。希望日を過ぎたら毎朝まとめて1件。決まれば止まる`, async () => {
    const w = loadPlugin(work.dir, work.data).world
    const texts = (from = 0) => w.told().slice(from).map(t => `${t.at} ${t.name} ${t.text}`)
    assert.deepEqual(texts(), [])
    // Opened on Tuesday the 22nd at ten: two business days later, at ten.
    assert.equal(w.advanceTo('2026-12-24T10:00'), null)
    assert.deepEqual(texts(), [first, second].map(t => `2026-12-24T10:00 森（見本） 「${t}」は、12月22日 10:00 から「返事待ち」のままです。返事が来ていれば確かめ、まだなら電話する番です`))
    // Wished for the 15th (Friday) and the 19th: the Monday after the first, and from the 20th both in one.
    assert.equal(w.advanceTo('2027-01-19T12:00'), null)
    assert.deepEqual(texts(2), ['2027-01-18T09:00', '2027-01-19T09:00'].map(at => `${at} 森（見本） 「${second}」は、こちらの希望日（1月15日）を過ぎましたが、「返事待ち」のままです。相手に電話するか、わけを書いて決める番です`))
    assert.equal(w.advanceTo('2027-01-20T17:00'), null)
    assert.deepEqual(texts(4), [`2027-01-20T09:00 森（見本） 「${first}」など、待ったまま止まっている記録が2件あります（朝の時点）`])
    for (const n of ['000002', '000003']) {
      const id = `${work.type}-${n}`
      const member = w.memberOf('u-mori')!
      const r = w.get(member, id); assert.ok(r.ok)
      const done = await w.act(member, { kind: 'human' }, id, 'cancel', { expectedVersion: r.value.record.version })
      assert.ok(done.ok, JSON.stringify(done))
    }
    assert.equal(w.advanceTo('2027-02-01T10:00'), null)
    assert.equal(texts().length, 5)
  })
}

test('時間は先にだけ進み、無い日時と先すぎる日は断る', () => {
  const w = loadPlugin(DELIVERY.dir, DELIVERY.data).world
  for (const to of ['2026-12-22T09:00', '2026-12-22T10:00', '2027-02-30T09:00', '2027-01-05', '2029-01-05T09:00', 'undefined']) assert.ok(w.advanceTo(to), to)
  assert.deepEqual(w.time(), { now: '2026-12-22T10:00', nextMorning: '2026-12-23T09:00' })
})

test('下見で進めると、知らせが出て、画面の時計も、動かした記録の日時も、その日時になる', async () => {
  const s = await startPreviewServer(loadPlugin(DELIVERY.dir, DELIVERY.data))
  try {
    const post = async (to: string) => (await fetch(`${s.url}/__kit/time`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to }) })).json() as Promise<{ now: string; told: unknown[]; refused: string | null }>
    const { now, told, refused } = await post('2026-12-25T09:00')
    assert.deepEqual([now, told.length, refused], ['2026-12-25T09:00', 2, null])
    assert.ok((await post('2026-12-24T09:00')).refused)
    const state = await (await fetch(`${s.url}/__kit/state`)).json() as { base: string }
    const clock = await (await fetch(`${state.base}__acb-kit-today.js`)).text()
    assert.equal(vm.runInNewContext(`${clock};const t = new Date(); [t.getDate(), t.getHours(), t.getMinutes()].join(' ')`), '25 9 0')
    assert.equal(clock, clockScript('2026-12-25T09:00'))
  } finally { await s.close() }
})
