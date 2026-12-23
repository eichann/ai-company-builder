/**
 * The disposable test company (src/real/): the core's real server, made from the kit sample's fixture, put back to
 * its start in seconds, reaching nothing off this machine.
 */
import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { startRealWorld, type RealWorld } from '../src/real/world'
import { parseCase } from '../src/real/cases'
import { runCase } from '../src/real/run-cases'
import { inspectCompany } from '../src/inspect'

const GUARD = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'src', 'real', 'outside-guard.mjs')

let w: RealWorld
before(async () => { w = await startRealWorld({ pluginDir: SAMPLE_DIR, fixturePath: SAMPLE_DATA }) }, { timeout: 120_000 })
after(async () => { await w?.close() })

const api = () => `/api/companies/${w.companyId}`
const deal = async (who: string, id = 'deal-000001') => (await w.as(who)('GET', `${api()}/records/item/${w.recordIds[id]}`)).data?.record

test('テスト会社は見本の人・役割・記録で始まり、見られる人の外の人には何も見えない', async () => {
  assert.deepEqual(Object.keys(w.recordIds).sort(), ['customer-000001', 'customer-000002', 'deal-000001', 'deal-000002', 'deal-000003'])
  assert.equal((await deal('u-tamura'))?.fields.amount, 1200000)
  // The sample's states, reached through the type's own actions (the import makes every record in its first state).
  assert.equal((await deal('u-tamura', 'deal-000003'))?.state, 'won')
  assert.equal((await w.as('u-kato')('GET', `${api()}/records/item/${w.recordIds['deal-000001']}`)).status, 404)
  const roles = await w.as('kit-owner')('GET', `${api()}/plugins/${w.pluginId}/roles`)
  assert.match(JSON.stringify(roles.data), new RegExp(w.userIds['u-ogawa']))
})

test('最初の状態に戻すと、そのあと変えたことは本体にも練習用のつなぎ先にも残らない', async () => {
  const before = await deal('u-tamura')
  const r = await w.as('u-tamura')('POST', `${api()}/plugins/${w.pluginId}/records/${before.id}/operations/update_deal`, { expectedVersion: before.version, fields: { next_step: '電話する' } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal((await deal('u-tamura'))?.fields.next_step, '電話する')
  const sent = (await w.sink('GET', '/__fake/requests')).body.requests.filter((q: { method: string }) => q.method === 'PATCH')
  assert.equal(sent.length, 1)

  const t0 = Date.now()
  await w.reset()
  assert.ok(Date.now() - t0 < 15_000, `reset took ${Date.now() - t0} ms`)
  const back = await deal('u-tamura')
  assert.equal(back?.fields.next_step, '見積もりを送る')
  assert.equal(back?.version, before.version)
  assert.deepEqual((await w.sink('GET', `/__fake/deals/${w.outsideIds['deal-000001']}`)).body.properties.hs_next_step, '見積もりを送る')
  assert.deepEqual((await w.sink('GET', '/__fake/requests')).body.requests, [])
})

test('テスト会社のサーバーは、この PC の外へはつながらない（練習用のつなぎ先だけに届く）', async () => {
  const local = createServer((_q, s) => s.end('ok'))
  await new Promise<void>(r => local.listen(0, '127.0.0.1', () => r()))
  const port = (local.address() as { port: number }).port
  try {
    const script = `
      const local = await fetch('http://127.0.0.1:${port}/').then(r => r.text(), e => 'failed ' + e.cause?.code)
      const outside = await fetch('http://192.0.2.1/').then(() => 'reached', e => 'refused ' + (e.cause?.code ?? e.code))
      const named = await fetch('https://example.com/').then(() => 'reached', e => 'refused ' + (e.cause?.code ?? e.code))
      console.log(JSON.stringify({ local, outside, named }))`
    // Run apart, without blocking this process (the local server above must answer).
    const r = await promisify(execFile)(process.execPath, ['--import', GUARD, '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 })
    assert.deepEqual(JSON.parse(r.stdout.trim()), { local: 'ok', outside: 'refused ECONNREFUSED', named: 'refused ECONNREFUSED' })
    assert.match(r.stderr, /\[outside-guard\] refused 192\.0\.2\.1:80/)
    assert.match(r.stderr, /\[outside-guard\] refused example\.com:443/)
  } finally { local.close() }
  // The test company's server is started with the guard, and nothing it did above tried to leave.
  assert.deepEqual(w.refusedOutside(), [])
})

test('受け入れのケースは本物のサーバーの答えで合否が決まり、違えばどの手順で何が違ったかを言う', async () => {
  const make = (steps: string) => {
    const r = parseCase('c.yaml', `name: 見られる人の外の人には見えない\nkind: counterexample\nsteps:\n${steps}`)
    if (!r.ok) throw new Error(r.problems.join('\n'))
    return r.value
  }
  const good = await runCase(w, make('  - { as: u-tamura, read: deal-000001 }\n  - { as: u-kato, read: deal-000001, expect: { status: 404, code: RECORD_NOT_FOUND } }\n  - { as: u-kato, count: deal, expect: { total: 0 } }\n'), '0.1.0')
  assert.equal(good.pass, true, JSON.stringify(good.failure))
  const wrong = await runCase(w, make('  - { as: u-tamura, read: deal-000001 }\n  - { as: u-kato, read: deal-000001, expect: { status: 200 } }\n'), '0.1.0')
  assert.equal(wrong.pass, false)
  assert.deepEqual(wrong.failure && { step: wrong.failure.step, expected: wrong.failure.expected, got: wrong.failure.got }, { step: 2, expected: { status: 200 }, got: { status: 404 } })
  // An expect that names no status still needs a success: a refusal never passes by saying nothing about it.
  const silent = await runCase(w, make('  - { as: u-kato, read: deal-000001, expect: { writes: 0 } }\n'), '0.1.0')
  assert.deepEqual(silent.failure && silent.failure.got, { status: 404 })
})

test('inspect は、その人に見えるものだけで、入っている版・型・操作・AI の制限を出す（会社の入れ物はオーナー・管理者だけ）', async () => {
  const member = await inspectCompany(w.as('u-tamura'), w.companyId)
  const plugin = member.plugins.find(p => p.id === 'sample-corporate-sales')
  assert.equal(plugin?.version, '0.1.0')
  assert.deepEqual(plugin?.types?.deal.money, ['amount'])
  assert.deepEqual(plugin?.operations?.update_deal.who, ['assignee', 'role:sales_manager', 'ai'])
  assert.deepEqual(member.aiLimits?.find(l => l.operation === 'update_deal')?.fields, { confidence: 'auto', next_step: 'auto', close_date: 'prior', amount: 'prior' })
  assert.equal(member.installs, null, 'a member is not shown the company\'s installs')

  const owner = await inspectCompany(w.as('kit-owner'), w.companyId)
  assert.deepEqual(owner.installs?.map(i => `${i.id}@${i.version}`).sort(), ['sample-corporate-sales@0.1.0', 'sample-hub@0.1.0'])
  assert.equal(owner.installs?.find(i => i.id === 'sample-corporate-sales')?.policies?.['update_deal.amount'], 'prior')
})

test('inspect が AI の制限を見るために作った鍵は、見終わると使えない', async () => {
  let token: string | null = null
  const watching = w.as('u-tamura')
  const spy: typeof watching = async (method, path, body, headers) => {
    const a = await watching(method, path, body, headers)
    if (path.endsWith('/me/record-tokens') && typeof a.data?.token === 'string') token = a.data.token
    return a
  }
  await inspectCompany(spy, w.companyId)
  assert.ok(token, 'a token was made for the listing')
  const after = await fetch(`${w.base}/api/records-ai/plugins`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(after.status, 401)
})

test('inspect は鍵を取り消せなかったとき、何もなかったように答えず止まる', async () => {
  const as = w.as('u-tamura')
  let tokenId: string | null = null
  const failingDelete: typeof as = async (method, path, body, headers) => {
    if (method === 'DELETE') return { status: 500, data: null, body: null }
    const a = await as(method, path, body, headers)
    if (path.endsWith('/me/record-tokens') && typeof a.data?.tokenId === 'string') tokenId = a.data.tokenId
    return a
  }
  await assert.rejects(inspectCompany(failingDelete, w.companyId), /鍵を取り消せませんでした/)
  assert.ok((await as('DELETE', `/api/companies/${w.companyId}/me/record-tokens/${tokenId}`)).status < 300)
  // A connection lost on the way is no revocation either.
  const throwingDelete: typeof as = async (method, path, body, headers) => {
    if (method === 'DELETE') throw new Error('connection lost')
    const a = await as(method, path, body, headers)
    if (path.endsWith('/me/record-tokens') && typeof a.data?.tokenId === 'string') tokenId = a.data.tokenId
    return a
  }
  await assert.rejects(inspectCompany(throwingDelete, w.companyId), /鍵を取り消せませんでした/)
  assert.ok((await as('DELETE', `/api/companies/${w.companyId}/me/record-tokens/${tokenId}`)).status < 300)
})
