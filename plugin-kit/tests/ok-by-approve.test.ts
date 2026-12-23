/**
 * An `ok_by` OK through the kit's approve, on the core's real server: the server takes such an OK only from an app whose
 * card shows its reasons (the app's version), and the kit approves as that app does — so a case that needs one passes.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { parseCase } from '../src/real/cases'
import { runCases } from '../src/real/run-cases'
import { startRealWorld } from '../src/real/world'

const CASE = `name: 金額の OK が要る決まりは、役割の人の承認でその OK になる
kind: example
why: キットの承認が、OK の理由を見せるアプリとして押すこと
steps:
  - { as: u-tamura, operation: update_deal, record: deal-000001, fields: { amount: 1500000 }, note: 値上げの相談, save: お願い, expect: { status: 202, outcome: approval-requested } }
  - { as: u-ogawa, approve: お願い, expect: { status: 200, state: approved } }
  - { sink: writes, expect: { writes: 1 } }
`

test('ok_by の OK が要るお願いも、キットの承認で承認できる（アプリの版を添えて押す）', { timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-ok-by-'))
  try {
    const dir = join(root, 'sample-corporate-sales@0.1.0')
    cpSync(SAMPLE_DIR, dir, { recursive: true })
    const type = join(dir, 'types', 'deal.md')
    const text = readFileSync(type, 'utf8')
    assert.ok(text.includes('\nstates: [open'))
    writeFileSync(type, text.replace('\nstates: [open', '\nrules:\n  amount_ok: { when: { amount: { gte: 1 } }, ok_by: role:sales_manager, say: 金額の変更には営業の責任者の OK が要ります }\nstates: [open'))
    const parsed = parseCase('ok-by.yaml', CASE)
    if (!parsed.ok) assert.fail(parsed.problems.join(' / '))
    const w = await startRealWorld({ pluginDir: dir, fixturePath: SAMPLE_DATA })
    try {
      const [r] = await runCases(w, [parsed.value], '0.1.0')
      assert.ok(r.pass, `手順 ${r.failure?.step}: 期待 ${JSON.stringify(r.failure?.expected)} / 実際 ${JSON.stringify(r.failure?.got)}`)
    } finally { await w.close() }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
