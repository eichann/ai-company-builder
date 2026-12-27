/**
 * The sample for a request sent on an outside site (sample-outside-request/), as a copy for two unlike works: 備品の購入
 * 申請 and 施設の利用申込み, the second made by changing only the words and the contents. On the core's real server: a
 * request whose arrival nobody has looked at is never sent again, only a person says it did not arrive, and only
 * who may take work over does.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { applyWaiverFile, waiversPathFor } from '../src/waivers'
import { readCases, runCases } from '../src/real/run-cases'
import { startRealWorld } from '../src/real/world'
import type { AcceptanceCase } from '../src/real/cases'
import { FIRST_WORK, GOODS, facilityApply } from './fixtures/facility-apply'

const root = mkdtempSync(join(tmpdir(), 'acb-outside-request-'))
after(() => rmSync(root, { recursive: true, force: true }))
const WORKS = [['備品の購入申請', GOODS], ['施設の利用申込み', facilityApply(root)]] as const

test('どの仕事でも同じ所（状態と操作・画面の共通のファイル）に、1つ目の仕事の言葉が無い', () => {
  const read = (f: string) => readFileSync(join(GOODS.dir, f), 'utf8')
  for (const f of ['ui/index.js', 'ui/where.js', 'ui/found.js', 'ui/index.html']) assert.doesNotMatch(read(f), FIRST_WORK, f)
  const flow = read('types/supply_request.md').replace(/^ {2}set_contents:.*$/m, '').split('# ここから下は、どの申請でも同じ')[1].split(/^---$/m)[0]
  assert.ok(flow.includes('start_sending'))
  assert.doesNotMatch(flow, FIRST_WORK)
})

for (const [name, work] of WORKS) {
  test(`${name}: check --strict で直す所も確かめる所も無い`, () => {
    const { findings } = applyWaiverFile(waiversPathFor(work.dir)!, basename(work.dir), checkFolder(work.dir, work.data).findings)
    assert.deepEqual(findings.filter(f => f.severity !== 'info'), [])
  })

  test(`${name}: サイトへ出す道は「準備中」からだけ。「届いたか確かめ中」から出られるのは、届いた・届いていなかった だけ`, () => {
    const { types, manifest } = checkFolder(work.dir, work.data)
    const t = types[work.type]
    const from = (s: string) => Object.entries(t.actions).filter(([, a]) => a.to !== null && (a.from ?? t.states).includes(s)).map(([n]) => n).sort()
    assert.deepEqual(from('confirming'), ['arrived', 'not_arrived'])
    // The AI's own word never opens the way to a second send.
    assert.deepEqual(Object.entries(t.actions).filter(([, a]) => a.who.includes('ai')).map(([n]) => n).sort(), ['arrived', 'look_at_site', 'start_sending'])
    // What it saw on the site moves nothing.
    assert.deepEqual([t.actions.look_at_site.to, Object.keys(t.actions.look_at_site.args)], [null, ['site_state', 'site_seen_at']])
    // Whatever the assignee presses, they can ask their AI for: only a role's own press is left out.
    assert.deepEqual(Object.entries(t.actions).filter(([, a]) => !a.who.includes('ai') && a.aiOnRequest?.join() !== 'assignee').map(([n]) => n), ['take_over'])
    // An end pressed by mistake goes back to waiting, never to where it can be sent.
    for (const end of ['approved', 'withdrawn']) assert.deepEqual(Object.entries(t.actions).filter(([, a]) => a.from?.includes(end)).map(([, a]) => a.to), ['applied'])
    // The AI's step starts where nothing is on its way.
    assert.deepEqual(manifest!.steps.apply.for, { type: work.type, state: 'preparing' })
  })

  test(`${name}: 受け入れのケースと引き継ぎが、本物のサーバーで通る`, { timeout: 300_000 }, async () => {
    const w = await startRealWorld({ pluginDir: work.dir, fixturePath: work.data })
    try {
      const cases: AcceptanceCase[] = readCases(join(work.dir, '..', 'acceptance')).map(r => { if (!r.parsed.ok) assert.fail(r.parsed.problems.join()); return r.parsed.value })
      assert.equal(cases.length, 2)
      assert.deepEqual((await runCases(w, cases, '0.1.0')).filter(r => !r.pass).map(r => [r.case.file, r.failure]), [])

      const id = `${work.type}-000002`
      const item = `/api/companies/${w.companyId}/records/item/${w.recordIds[id]}`
      const act = async (who: string, action: string, args: object) => {
        const { version } = (await w.as('kit-owner')('GET', item)).data.record
        return (await w.as(who)('POST', `${item}/actions/${action}`, { expectedVersion: version, args })).status
      }
      assert.equal(await act('u-sakai', 'start_sending', { applied_on: '2026-12-22', applicant: w.userIds['u-sakai'] }), 200)
      assert.equal(await act('u-hara', 'arrived', { number: 'R-0001', seen_at: '2026-12-22T01:00:00.000Z' }), 403)
      assert.equal(await act('u-sakai', 'take_over', { assignee: w.userIds['u-sakai'] }), 403)
      assert.equal(await act('u-hara', 'take_over', { assignee: w.userIds['u-hara'] }), 200)
      assert.equal(await act('u-hara', 'arrived', { number: 'R-0001', seen_at: '2026-12-22T01:00:00.000Z' }), 200)
      const { state, fields } = (await w.as('u-hara')('GET', item)).data.record
      // Who sent it stays who sent it, though another has it now.
      assert.deepEqual([state, fields.number, fields.applied_on, fields.applicant, fields.next_actor], ['applied', 'R-0001', '2026-12-22', w.userIds['u-sakai'], w.userIds['u-hara']])
      assert.equal((await w.as('u-noda')('GET', item)).status, 404)
    } finally { await w.close() }
  })
}
