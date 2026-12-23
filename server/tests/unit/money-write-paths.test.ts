/**
 * Every road that writes a money field outside, enumerated (「見込みの金額はまとめて承認」, owner 2026-12-17: お金の欄はいつも承認).
 * A money field is never `auto` (writeAsksFirst), so a plugin operation that carries one becomes an approval request; what
 * runs it after the approval is `executeApproved`, called by the one approve (services/approvals.ts), which first passes the
 * approved-content gate (`approveShown`). The batch card (services/approval-batches.ts) only calls that approve, once per
 * item. The scan lists each send into the outside system and each caller of the approval seam: a new road fails here until
 * it is placed (and asks first). The values each send carries are checked as whole yen by plugin-money-out-paths.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

const SRC = resolve(__dirname, '../../src')
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? filesUnder(p) : p.endsWith('.ts') ? [p] : []
  })
}
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const sources = filesUnder(SRC).map(f => ({ file: relative(SRC, f), text: strip(readFileSync(f, 'utf8')) }))
const text = (file: string) => sources.find(s => s.file === file)!.text
const callers = (re: RegExp) => sources.flatMap(s => [...s.text.matchAll(re)].map(() => s.file)).sort()
/** The body of the function (or method) a position is in, from its nearest `async` start. */
const between = (t: string, from: string, to: string) => t.slice(t.indexOf(from), t.indexOf(to, t.indexOf(from)))

describe('お金の欄を外へ書く道は、どれも人の承認を通る（道を足すと落ちる）', () => {
  it('外へ値を送る呼び出しは、直接の実行・承認のあと・取り消しの3か所だけ', () => {
    expect(callers(/\b(?:sending\.)?(sendAndSettle|sendCreate|sendNewRecord)\(/g).filter(f => f !== 'services/plugins/plugin-operation-sending.ts')).toEqual([
      ...Array(3).fill('services/plugins/plugin-operation-approvals.ts'),
      'services/plugins/plugin-operation-undo.ts',
      ...Array(3).fill('services/plugins/plugin-operations.ts'),
    ])
  })

  it('直接の実行と取り消しは、承認の要る欄（お金の欄）があれば送る前に断る', () => {
    const run = between(text('services/plugins/plugin-operations.ts'), 'async run(member: Member', 'await sendAndSettle(')
    expect(run).toMatch(/if \(policy\.prior\.length > 0\) return [^\n]*approvalRequired\(/)
    const attached = between(text('services/plugins/plugin-operations.ts'), 'async function runAttached(', 'await sendCreate(')
    expect(attached).toMatch(/if \(policy !== 'auto'\) return [^\n]*approvalRequired\(\)/)
    const create = between(text('services/plugins/plugin-operations.ts'), 'async createRecord(member: Member', 'return sendNewRecord(')
    expect(create).toMatch(/if \(policy !== 'auto'\) return [^\n]*approvalRequired\(\)/)
    // The undo's checks (one copy, shared with the history's ［元に戻す］) refuse it, and the undo goes through them before it sends.
    const undoChecks = between(text('services/plugins/plugin-operation-undo.ts'), 'function check(', 'async function undo(')
    expect(undoChecks).toMatch(/if \(policy\.prior\.length \+ policy\.off\.length > 0\) return no\(conflict\([^\n]*'APPROVAL_REQUIRED'/)
    const undo = between(text('services/plugins/plugin-operation-undo.ts'), 'async function undo(', 'await sending.sendAndSettle(')
    expect(undo).toMatch(/const checked = check\(/)
    // The split itself is the core's one copy (the kit's practice company applies it too).
    const checks = strip(readFileSync(resolve(SRC, '../../shared/core/plugin-policies.ts'), 'utf8'))
    expect(checks).toMatch(/if \(p === 'prior' \|\| \(p === 'auto' && closing\.includes\(f\)\)\) prior\.push\(f\)/)
  })

  it('承認のあとに送るのは承認の1か所だけで、見せた中身の確かめ（承認した中身の関門）を先に通る', () => {
    expect(callers(/\.executeApproved\(/g)).toEqual(['services/approvals.ts'])
    const approvals = text('services/approvals.ts')
    const approve = approvals.slice(approvals.indexOf('async approve(member: Member'), approvals.indexOf('async sendBack(member: Member'))
    const gate = approve.indexOf('approveShown(fixed, member.companyId, \'approval\', a.row.id, b.hash)')
    expect(gate).toBeGreaterThan(-1)
    expect(approve.indexOf('if (!shownOk.ok) return refuse(')).toBeGreaterThan(gate)
    expect(approve.indexOf('operations.executeApproved(')).toBeGreaterThan(gate)
    expect(approve).toMatch(/JSON\.parse\(approvedText\(shownOk\.approved, member\.companyId\)\)/)
    // From a batch card, the threshold is asked again right before it leaves (inside approverNow).
    expect(approve).toMatch(/const approverNow = \(\): boolean => \{[\s\S]*?if \(route\.batch && !route\.batch\(payload\)\) return false[\s\S]*?\n {8}\}/)
  })

  it('まとめての承認は、1件ずつ同じ承認を呼ぶだけ（自分では送らず、承認の前に毎回しきい値を確かめ直す）', () => {
    const batches = text('services/approval-batches.ts')
    expect(batches).not.toMatch(/executeApproved|sendAndSettle|plugin-operation|services\/plugins/)
    const approveOne = batches.slice(batches.indexOf('async function approveOne('), batches.indexOf('return {', batches.indexOf('async function approveOne(')))
    expect(approveOne).toMatch(/await approvals\.approve\(member, id, \{ hash, reason \}, \{ batch: stillSmall \}\)/)
    const batchApprove = batches.slice(batches.indexOf('async approve(member: Member, key: string'), batches.indexOf('async sendBack(member: Member, key: string'))
    expect(batchApprove).toMatch(/const v = await inCard\(member, key, id\)\n\s*if \(!v\) \{ results\.push\(result\(id, 'not-in-batch'/)
    expect(batches).toMatch(/const window = batchOf\(v\.changes, field => deps\.settingOf\(member\.companyId, v\.pluginId, field\)\)/)
  })
})
