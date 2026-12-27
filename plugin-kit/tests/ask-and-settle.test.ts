/**
 * The sample for a date asked of someone outside (sample-delivery-check/), as a copy for two unlike works: 納期の確認 and
 * 面談の日程確認, the second made by changing only the words and the contents. On the core's real server: only a clear
 * answer settles as it is, only the assignee settles, and nobody telephones past an answer that has come.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { readCases, runCases } from '../src/real/run-cases'
import { startRealWorld } from '../src/real/world'
import type { AcceptanceCase } from '../src/real/cases'
import { COMMON_FROM, DELIVERY, FIRST_WORK, interviewDate } from './fixtures/interview-date'

const root = mkdtempSync(join(tmpdir(), 'acb-ask-and-settle-'))
after(() => rmSync(root, { recursive: true, force: true }))
const WORKS = [['納期の確認', DELIVERY], ['面談の日程確認', interviewDate(root)]] as const

test('どの仕事でも同じ所（欄・状態・操作・待ち）に、1つ目の仕事の言葉が無い', () => {
  const text = readFileSync(join(DELIVERY.dir, 'types/order_line.md'), 'utf8')
  const common = text.split(COMMON_FROM)[1].split(/^unique:$/m)[0]
  assert.ok(common.includes('confirm:') && common.includes('no_answer:'))
  assert.doesNotMatch(common, FIRST_WORK)
})

test('2つ目の仕事の型に、1つ目の仕事の言葉が残っていない', () => {
  assert.doesNotMatch(readFileSync(join(WORKS[1][1].dir, 'types/interview_date.md'), 'utf8'), FIRST_WORK)
})

for (const [name, work] of WORKS) {
  test(`${name}: check --strict で直す所も確かめる所も無い`, () => {
    assert.deepEqual(checkFolder(work.dir, work.data).findings.filter(f => f.severity !== 'info'), [])
  })

  test(`${name}: 決めるのは担当だけ。AI が自分から進められるのは、聞く文と、答えを欄に入れる事だけ`, () => {
    const t = checkFolder(work.dir, work.data).types[work.type]
    const actions = Object.entries(t.actions)
    const settling = actions.filter(([, a]) => a.to === 'confirmed' || a.to === 'decided')
    assert.deepEqual(settling.map(([n, a]) => [n, a.who, a.aiOnRequest]), [['confirm', ['assignee'], undefined], ['decide', ['assignee'], undefined]])
    assert.deepEqual(actions.filter(([, a]) => a.who.includes('ai')).map(([n, a]) => [n, a.to]), [
      ['drafted', 'to_send'], ['cannot_draft', 'to_send'], ['reply_read', null], ['reply_no_date', null],
    ])
  })

  test(`${name}: 「返事待ち」に入る道では、「このまま決められる答えか」が空にならない`, () => {
    // Empty, it would hold back no press of 「この日で決める」 (`who_unless` matches a value, never an empty field).
    const t = checkFolder(work.dir, work.data).types[work.type]
    const asks = (a: { args: object; optional?: string[] }) => 'clear' in a.args && !(a.optional ?? []).includes('clear')
    const into = Object.entries(t.actions).filter(([, a]) => a.to === 'waiting' && !asks(a))
    // Only from 「電話中」, which is reached from 「返事待ち」 alone.
    assert.deepEqual(into.map(([n, a]) => [n, a.from]), [['call_missed', ['calling']]])
    assert.deepEqual(Object.values(t.actions).filter(a => a.to === 'calling').map(a => a.from), [['waiting'], ['waiting']])
    assert.deepEqual(t.createStates ?? [t.initial], ['preparing'])
    assert.equal(t.fields.clear.onCreate, 'refuse')
  })

  test(`${name}: 受け入れのケースが、本物のサーバーで通る。同じ物は2つ作れない`, { timeout: 300_000 }, async () => {
    const w = await startRealWorld({ pluginDir: work.dir, fixturePath: work.data })
    try {
      const cases: AcceptanceCase[] = readCases(join(work.dir, '..', 'acceptance')).map(r => { if (!r.parsed.ok) assert.fail(r.parsed.problems.join()); return r.parsed.value })
      assert.equal(cases.length, 3)
      assert.deepEqual((await runCases(w, cases, '0.1.0')).filter(r => !r.pass).map(r => [r.case.file, r.failure]), [])

      const { fields, title } = JSON.parse(readFileSync(work.data, 'utf8')).records[0]
      const again = { ...fields, assignee: w.userIds['u-mori'], next_actor: w.userIds['u-mori'] }
      const make = (more: object) => w.as('u-mori')('POST', `/api/companies/${w.companyId}/records/item`, { type: work.type, title, fields: { ...again, ...more } })
      assert.equal((await make({})).status, 409)
      assert.equal((await make({ [work.of]: 'もう1つ' })).status, 201)
      // What the counterpart said, and that it is clear, is never put in as the record is made.
      assert.equal((await make({ [work.of]: '別の物', clear: 'yes' })).body.code, 'FIELD_NOT_ON_CREATE')
    } finally { await w.close() }
  })
}
