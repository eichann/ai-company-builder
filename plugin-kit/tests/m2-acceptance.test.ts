/**
 * M2's mandatory acceptance suite (plugin-kit/sample/acceptance/m2-*.yaml) for the sample 法人営業, on a test company
 * of the core's real server. Each case was checked against the guard it names by breaking that guard once in the
 * server (see the PR): the case fails without it.
 */
import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { readCases, runCases } from '../src/real/run-cases'
import { startRealWorld } from '../src/real/world'
import type { AcceptanceCase } from '../src/real/cases'

const DIR = join(SAMPLE_DIR, '..', 'acceptance')
const M2 = [
  'm2-1-amount-changed-needs-new-approval.yaml',
  'm2-2-outside-audience-sees-nothing.yaml',
  'm2-3-unknown-send-not-sent-twice.yaml',
  'm2-4-approver-must-hold-the-role.yaml',
]

test('M2 の必須の受け入れ（金額が変われば承認し直す・見られる人の外には出ない・分からない送信は二度送らない・決められた役割の人が承認する）が本物のサーバーで通る', { timeout: 300_000 }, async () => {
  const read = readCases(DIR)
  assert.deepEqual(read.filter(r => M2.includes(r.file)).map(r => r.file), M2, 'every M2 case is there')
  const cases: AcceptanceCase[] = []
  for (const r of read) {
    if (!r.parsed.ok) assert.fail(`${r.file}: ${r.parsed.problems.join(' / ')}`)
    assert.notEqual(r.parsed.value.approval, 'changed', `${r.file}: changed after its approval`)
    cases.push(r.parsed.value)
  }
  const w = await startRealWorld({ pluginDir: SAMPLE_DIR, fixturePath: SAMPLE_DATA })
  try {
    const results = await runCases(w, cases, '0.1.0')
    const failed = results.filter(r => !r.pass).map(r => `${r.case.file} 手順 ${r.failure?.step}: 期待 ${JSON.stringify(r.failure?.expected)} / 実際 ${JSON.stringify(r.failure?.got)}`)
    assert.deepEqual(failed, [])
    assert.deepEqual(w.refusedOutside(), [])
  } finally { await w.close() }
})
