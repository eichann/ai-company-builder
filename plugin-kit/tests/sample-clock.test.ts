/** The sample company's 「きょう」 (src/sample-clock.ts): what its records are stamped with, what a screen's `Date` says, and what may be written. */
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import vm from 'node:vm'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { loadPlugin } from '../src/load'
import { clockScript } from '../src/sample-clock'
import { sampleDataProblems, typesWithCore } from '../src/sample-data'
import { createWorld } from '../src/world'

const { check, data } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)

test('見本に today を書くと、記録の日時も、動かしたあとの日時も、その日になる', async () => {
  const w = createWorld({ manifest: check.manifest!, types: typesWithCore(check.types), data: { ...data, today: '2025-03-10' } })
  const member = w.memberOf('u-tamura')!
  const day = () => { const r = w.get(member, 'deal-000001'); assert.ok(r.ok); return new Date(r.value.record.updatedAt).toDateString() }
  assert.equal(day(), 'Mon Mar 10 2025')
  const r = await w.act(member, { kind: 'human' }, 'deal-000001', 'set_confidence', { expectedVersion: 1, args: { confidence: 'a' } })
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(day(), 'Mon Mar 10 2025')
})

test('画面の Date は「きょう」から始まり、時刻を渡した時と日付の計算は変わらない', () => {
  const run = (code: string) => vm.runInNewContext(`${clockScript('2025-03-10')};${code}`) as unknown
  assert.equal(run('new Date().toDateString()'), 'Mon Mar 10 2025')
  assert.equal(run('new Date(Date.now()).toDateString()'), 'Mon Mar 10 2025')
  assert.match(String(run('Date()')), /^Mon Mar 10 2025/)
  assert.equal(vm.runInNewContext(`${clockScript('2025-03-10', true)};const from = Date.now(); let n = 0; while (n < 3e6) n++; Date.now() - from + ' ' + new Date().getHours() + ' ' + new Date().getMinutes() + ' ' + new Date().getMilliseconds()`), '0 10 0 0')
  assert.equal(run('new Date(0).toISOString() + Date.UTC(1970, 0, 2) + (new Date() instanceof Date)'), '1970-01-01T00:00:00.000Z86400000true')
})

test('today がある日付でなければ、見本データの直すところになる', () => {
  const problems = (today: unknown) => sampleDataProblems({ ...data, today } as never, check.manifest!, typesWithCore(check.types)).filter(p => p.includes('today'))
  assert.deepEqual(problems('2025-03-10'), [])
  for (const bad of ['2025-02-30', '3月10日', 20250310, '']) assert.equal(problems(bad).length, 1, String(bad))
})
