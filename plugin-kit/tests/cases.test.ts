/** Acceptance cases (src/real/cases.ts): their form, and the rule that an approved expectation changes only with a recorded re-approval. */
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkCaseFolder } from '../src/real/case-folder'
import { baseProblems, caseFingerprint, parseCase, type AcceptanceCase } from '../src/real/cases'
import { parseYamlLite } from '../src/contract'

const STEPS = `steps:
  - { as: u-tamura, operation: update_deal, record: deal-000001, fields: { amount: 1500000 }, save: お願い, expect: { status: 202 } }
  - { as: u-mori, approve: お願い, expect: { status: 404 } }
  - { sink: writes, expect: { writes: 0 } }
`
const stepsOf = (text: string) => (parseYamlLite(text) as { ok: true; value: { steps: unknown } }).value.steps
const FP = caseFingerprint(stepsOf(STEPS))
const head = 'name: 承認する人のほかは承認できない\nkind: counterexample\n'
const ok = (text: string): AcceptanceCase => {
  const r = parseCase('a.yaml', text)
  if (!r.ok) throw new Error(r.problems.join('\n'))
  return r.value
}

test('AI が足したケースは「提案」として動き、承認済みとは数えない', () => {
  assert.equal(ok(head + STEPS).approval, 'proposed')
})

test('承認したときの手順と期待する結果のままなら「承認済み」', () => {
  assert.equal(ok(`${head}${STEPS}approved:\n  - { by: 山田（FDE）, on: 2026-12-19, fingerprint: "${FP}" }\n`).approval, 'approved')
})

test('承認のあとで期待する結果を変えると、承認し直した人を書き足すまで通らない', () => {
  const changed = STEPS.replace('expect: { status: 404 }', 'expect: { status: 200 }')
  const once = `approved:\n  - { by: 山田（FDE）, on: 2026-12-19, fingerprint: "${FP}" }\n`
  assert.equal(ok(head + changed + once).approval, 'changed')
  // The name only, or the date only, is no re-approval: the newest approval must be of these very steps.
  const again = `${once}  - { by: 山田（FDE）, on: 2026-12-20, fingerprint: "${caseFingerprint(stepsOf(changed))}" }\n`
  assert.equal(ok(head + changed + again).approval, 'approved')
})

test('これまでの承認は書き換えられず、承認済みのケースは消せない（元のブランチと比べる）', () => {
  const base = ok(`${head}${STEPS}approved:\n  - { by: 山田（FDE）, on: 2026-12-19, fingerprint: "${FP}" }\n`)
  const rewritten = ok(`${head}${STEPS}approved:\n  - { by: 別の人, on: 2026-12-19, fingerprint: "${FP}" }\n`)
  const added = ok(`${head}${STEPS}approved:\n  - { by: 山田（FDE）, on: 2026-12-19, fingerprint: "${FP}" }\n  - { by: 佐藤, on: 2026-12-21, fingerprint: "${FP}" }\n`)
  assert.equal(baseProblems(base, rewritten).length, 1)
  assert.equal(baseProblems(base, null).length, 1)
  assert.deepEqual(baseProblems(base, added), [])
  assert.deepEqual(baseProblems(ok(head + STEPS), null), [], 'a proposal may be removed')
})

test('ケースの中で作った記録は save の名前で使え、まだない名前・見本の id と紛れる名前は、動かす前に分かる', () => {
  const create = '  - { as: u-aoki, screen: { op: records.create, args: { type: deal } }, save: 月の行 }\n'
  ok(`${head}steps:\n${create}  - { as: u-aoki, read: 月の行 }\n  - { as: u-aoki, screen: { op: records.get, args: { recordId: "{record:月の行}" } } }\n`)
  const r = parseCase('c.yaml', `${head}steps:\n  - { as: u-aoki, act: win, record: 月の行 }\n  - { as: u-aoki, screen: { op: records.get, args: { recordId: "{record:先の行}" } } }\n${create.replace('月の行', 'deal-000009')}`)
  const text = r.ok ? '' : r.problems.join('\n')
  assert.match(text, /steps\[1\]: 記録「月の行」は、見本の id でも、前の手順の save の名前でもありません/)
  assert.match(text, /steps\[2\]: 記録「先の行」/)
  assert.match(text, /steps\[3\]: save の名前「deal-000009」は見本の id と同じ形です/)
})

test('ケースの書き方の誤りは、どこが違うかを言って止まる', () => {
  const r = parseCase('b.yaml', `${head}steps:\n  - { as: u-ogawa, approve: まだない }\n  - { as: u-tamura, read: deal-000001, url: x }\n  - { outside: { record: deal-000001, set: {} }, as: u-tamura }\n`)
  assert.equal(r.ok, false)
  const text = r.ok ? '' : r.problems.join('\n')
  assert.match(text, /「まだない」は前の手順の save にありません/)
  assert.match(text, /read に「url」は書けません/)
  assert.match(text, /outside は人として行いません/)
})

test('PR の元と比べて、承認の書き換え・承認済みケースの削除・読めない元は止まる', () => {
  const repo = mkdtempSync(join(tmpdir(), 'acb-kit-cases-'))
  const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', ...args], { cwd: repo, stdio: 'ignore' })
  try {
    const dir = join(repo, 'acceptance')
    mkdirSync(dir)
    const approvedText = `${head}${STEPS}approved:\n  - { by: 山田（FDE）, on: 2026-12-19, fingerprint: "${FP}" }\n`
    writeFileSync(join(dir, 'a.yaml'), approvedText)
    writeFileSync(join(dir, 'b.yaml'), approvedText)
    g('init', '-q')
    g('add', '-A')
    g('commit', '-qm', 'base')
    assert.deepEqual(checkCaseFolder(dir, 'HEAD').problems, [])
    writeFileSync(join(dir, 'a.yaml'), approvedText.replace('by: 山田（FDE）', 'by: 別の人'))
    rmSync(join(dir, 'b.yaml'))
    assert.deepEqual(checkCaseFolder(dir, 'HEAD').problems.map(p => p.file).sort(), ['a.yaml', 'b.yaml'])
    assert.deepEqual(checkCaseFolder(dir, 'no-such-ref').problems.map(p => p.file), ['(base)'])
    // Every case removed, the folder with them: still compared with the base.
    rmSync(dir, { recursive: true, force: true })
    assert.deepEqual(checkCaseFolder(dir, 'HEAD').problems.map(p => p.file).sort(), ['a.yaml', 'b.yaml'])
  } finally { rmSync(repo, { recursive: true, force: true }) }
})
