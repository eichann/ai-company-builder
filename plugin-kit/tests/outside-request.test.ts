/**
 * The sample for a request sent on an outside site (sample-outside-request/), as a copy for two unlike works: 備品の購入
 * 申請 and 施設の利用申込み, the second made by changing only the words and the contents. On the core's real server: a
 * request whose arrival nobody has looked at is never sent again, only a person says it did not arrive, and only
 * who may take work over does.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { applyWaiverFile, waiversPathFor } from '../src/waivers'
import { readCases, runCases } from '../src/real/run-cases'
import { APPROVING_APP } from '../src/real/api'
import { startRealWorld } from '../src/real/world'
import type { AcceptanceCase } from '../src/real/cases'
import { FIRST_WORK, GOODS, facilityApply } from './fixtures/facility-apply'

const root = mkdtempSync(join(tmpdir(), 'acb-outside-request-'))
after(() => rmSync(root, { recursive: true, force: true }))
const WORKS = [['備品の購入申請', GOODS], ['施設の利用申込み', facilityApply(root)]] as const

test('どの仕事でも同じ所（状態と操作・画面の共通のファイル）に、1つ目の仕事の言葉が無い', () => {
  const read = (f: string) => readFileSync(join(GOODS.dir, f), 'utf8')
  for (const f of ['ui/index.js', 'ui/where.js', 'ui/found.js', 'ui/ok.js', 'ui/index.html']) assert.doesNotMatch(read(f), FIRST_WORK, f)
  const flow = read('types/supply_request.md').replace(/^ {2}set_contents:.*$/m, '').split('# ここから下は、どの申請でも同じ')[1].split(/^---$/m)[0]
  assert.ok(flow.includes('start_sending'))
  assert.doesNotMatch(flow, FIRST_WORK)
})

for (const [name, work] of WORKS) {
  test(`${name}: check --strict で直す所も確かめる所も無い`, () => {
    const { findings } = applyWaiverFile(waiversPathFor(work.dir)!, basename(work.dir), checkFolder(work.dir, work.data).findings)
    assert.deepEqual(findings.filter(f => f.severity !== 'info'), [])
  })

  test(`${name}: 社内の OK が要らない仕事は、決まりと役割を消すだけでよい`, () => {
    const into = mkdtempSync(join(root, 'no-ok-'))
    const dir = join(into, basename(work.dir))
    cpSync(work.dir, dir, { recursive: true })
    const cut = (f: string, what: RegExp) => { const t = readFileSync(join(dir, f), 'utf8'); assert.match(t, what); writeFileSync(join(dir, f), t.replace(what, '')) }
    cut(`types/${work.type}.md`, /^rules:\n(  .*\n)+/m)
    cut('plugin.yaml', /^  approver: .*\n/m)
    const company = JSON.parse(readFileSync(work.data, 'utf8'))
    delete company.roles.approver
    writeFileSync(join(into, basename(work.data)), JSON.stringify(company))
    const { findings } = applyWaiverFile(waiversPathFor(work.dir)!, basename(work.dir), checkFolder(dir, join(into, basename(work.data))).findings)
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

      // 社内の OK: the value that needs it (100,000円 / 50人) goes in only with the approver's OK, before the site and after it came back.
      const api = `/api/companies/${w.companyId}`
      const first = w.recordIds[`${work.type}-000001`]
      const now = async () => (await w.as('kit-owner')('GET', `${api}/records/item/${first}`)).data.record
      const [field, line] = work.type === 'supply_request' ? ['amount', 100_000] : ['headcount', 50]
      const screen = async (op: string, args: object) => (await w.as('u-sakai')('POST', `${api}/plugin-bridge`, { pluginId: w.pluginId, version: '0.1.0', op, args, pressed: true }))
      const status = async () => (await screen('approvals.status', { recordId: first })).data.approvals as Array<{ id: string; operation: string; state: string; outdated?: true }>
      const set = async (value: number) => (await screen('records.act', { recordId: first, action: 'set_contents', expectedVersion: (await now()).version, args: { [field]: value } })).status
      const ask = async (value: number) => screen('records.request_ok', { recordId: first, action: 'set_contents', input: { expectedVersion: (await now()).version, args: { [field]: value } } })
      const approve = async (who: string, approval: string) => (await w.as(who)('POST', `${api}/approvals/${approval}/approve`, { hash: (await w.as('u-hara')('GET', `${api}/approvals/${approval}`)).data.approval.hash, reason: '使う理由を見ました' }, APPROVING_APP)).status
      while ((await now()).state !== 'preparing') {
        const step = { applied: ['returned', { return_reason: '日付', seen_at: '2026-12-23T01:00:00.000Z' }], returned: ['fix_again', { numbers_before: 'R-0002' }] }[(await now()).state as 'applied' | 'returned']
        assert.equal((await screen('records.act', { recordId: first, action: step[0], expectedVersion: (await now()).version, args: step[1] })).status, 200)
      }
      assert.equal(await set(line - 1), 200)
      assert.equal(await set(line), 409)
      assert.equal((await ask(line)).status, 202)
      const [waits] = await status()
      assert.deepEqual([waits.operation, waits.state, waits.outdated], ['set_contents', 'pending', undefined])
      assert.equal((await now()).fields[field], line - 1)
      assert.equal(await approve('u-sakai', waits.id), 403)
      assert.equal(await approve('u-hara', waits.id), 200)
      assert.equal((await now()).fields[field], line)
      assert.equal((await status())[0].state, 'approved')
      // Raised after the OK: asked again. The server does not stop a sending meanwhile, but what goes is the value that has its OK,
      // and the OK that comes too late changes nothing.
      assert.equal(await set(line * 2), 409)
      assert.equal((await ask(line * 2)).status, 202)
      const late = (await status())[0].id
      assert.equal((await screen('records.act', { recordId: first, action: 'start_sending', expectedVersion: (await now()).version, args: { applied_on: '2026-12-24' } })).status, 200)
      assert.equal((await status())[0].outdated, true)
      assert.equal(await approve('u-hara', late), 409)
      assert.deepEqual([(await now()).state, (await now()).fields[field]], ['confirming', line])

      // The approver's own: put to an administrator, as nobody else holds the role; their own OK counts nowhere.
      const hers = (op: string, args: object) => w.as('u-hara')('POST', `${api}/plugin-bridge`, { pluginId: w.pluginId, version: '0.1.0', op, args, pressed: true })
      const me = w.userIds['u-hara']
      const { data: made } = await hers('records.create', { type: work.type, title: '承認者の分', requestId: 'own-0001', fields: { assignee: me, prepared_on: '2026-12-22', sent_to: 'サイト' } })
      const own = { recordId: made.record.id, action: 'set_contents', input: { expectedVersion: made.record.version, args: { [field]: line } } }
      assert.equal((await hers('records.act', { recordId: own.recordId, action: own.action, ...own.input })).status, 409)
      const mine = (await hers('records.request_ok', own)).data.approval.id
      assert.equal(await approve('u-hara', mine), 403)
      assert.equal(await approve('u-kanri', mine), 200)
      assert.equal((await w.as('u-hara')('GET', `${api}/records/item/${own.recordId}`)).data.record.fields[field], line)
    } finally { await w.close() }
  })
}
