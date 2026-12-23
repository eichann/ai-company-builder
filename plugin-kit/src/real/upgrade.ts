/**
 * `acb-kit upgrade-test <old version> <new version>`: a company that uses the old version is moved to the new one
 * and back, on the core's real server, and what its people had must still be there.
 *
 * 1. The packages alone (upgrade-compare.ts): something removed, or a required argument added, stops here and names it.
 *    How many of the sample's records do not meet the new version's `rules` today is said here too (never a stop),
 *    and an option or state added that a table or a 業務の関数 leaves out (left-out-choices.ts; never a stop either).
 * 2. The cases that pass on the old version are the old ways of working; each must pass after the change, and again
 *    after going back. (One that does not pass on the old version is the new version's own: said.)
 * 3. With requests waiting for approval — the ones the cases make — the records (state, fields, links, version), who
 *    sees them, the role holders and the company's settings are the same before and after. How many waiting requests
 *    must be asked again is said before the change, then checked: approving one sends nothing, asking again works, and
 *    the same people may approve.
 * 4. Records the new version made (its own cases, each passing on it) stay as they were when the company goes back.
 *
 * Judged only on what the server answers and what reached the practice outside service.
 */
import { resolve } from 'node:path'
import { checkFolder, type CheckResult } from '../checker'
import { leftOutChoices } from '../left-out-choices'
import { loadSampleData } from '../sample-data'
import { unmetLines } from '../type-rules'
import { compareVersions } from '../upgrade-compare'
import type { AcceptanceCase } from './cases'
import { approve, ask, askAll, changes, factsOf, failureOf, goneOf, holding, lostWays, nameOf, otherApprovers, reporter, type Say } from './company-use'
import { writesOut } from './run-cases'
import { startRealWorld } from './world'

export interface UpgradeOptions {
  beforeDir: string
  afterDir: string
  /** The old version's sample company (the new version's records are made from the cases). */
  fixturePath: string
  cases: AcceptanceCase[]
  say: Say
}

function packageOf(dir: string) {
  const c: CheckResult = checkFolder(dir)
  const errors = c.findings.filter(f => f.severity === 'error')
  if (!c.manifest || errors.length) throw new Error([`${dir}: 包みに直すところがあります（acb-kit check）:`, ...errors.map(f => `- ${f.where}: ${f.message}`)].join('\n'))
  return { manifest: c.manifest, types: c.types, functions: c.pkg.functions }
}

/** Runs the whole check; true when nothing of the old version's use was lost. */
export async function upgradeTest(o: UpgradeOptions): Promise<boolean> {
  const { say } = o
  const { good, check } = reporter(say)

  const before = packageOf(o.beforeDir)
  const after = packageOf(o.afterDir)
  if (before.manifest.id !== after.manifest.id) throw new Error(`別のプラグインです（${before.manifest.id} と ${after.manifest.id}）`)
  const [v1, v2] = [before.manifest.version, after.manifest.version]
  const later = v1.split('.').map(Number).map((n, i) => Number(v2.split('.')[i]) - n).find(d => d !== 0) ?? 0
  if (later <= 0) throw new Error(`新しい版（${v2}）は前の版（${v1}）より大きい番号にしてください（前の版、新しい版の順に渡します）`)

  say('head', `宣言を比べる（${v1} → ${v2}）`)
  const compared = compareVersions(before, after)
  check('前からの操作・引数・欄・状態が、新しい版にもそのままある', compared.breaking)
  for (const n of compared.notes) say('note', `わざとか確かめる: ${n}`)
  // The two versions given, which need not be side by side (check compares with the one beside it).
  for (const l of leftOutChoices(before, after)) say('note', `${l.where}: ${l.message}`)
  const unmet = Object.values(after.types).some(t => t.rules) ? unmetLines(after.types, loadSampleData(o.fixturePath)) : null
  if (unmet) say('note', unmet.join('\n    '))
  // The server would refuse the change, or people would be refused after it: nothing more to learn from a company.
  if (!good()) return false

  const w = await startRealWorld({ pluginDir: o.beforeDir, otherVersionDirs: [resolve(o.afterDir)], fixturePath: o.fixturePath })
  try {
    const change = async (to: string) => {
      const r = await w.as('kit-owner')('PUT', `/api/companies/${w.companyId}/plugins/${w.pluginId}`, { version: to, keyId: null })
      if (r.status !== 200) throw new Error(`${to} に入れ替えられません: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 600)}`)
    }
    say('head', `前の版（${v1}）で使う`)
    const { old, rest: newOnly } = await holding(w, o.cases, v1, `${v1} では通らないケース（新しい版のケースとして扱います）`, say)
    // Without one way of working that held before, "still works" would be said of nothing.
    check(`${v1} で通るケース ${old.length} 件（前からのやり方）`, old.length ? [] : ['1件もありません。前の版で通るケースを acceptance に書いてください'])

    const oldTypes = Object.keys(before.types)
    const roles = Object.keys(before.manifest.roles)

    const requests = await askAll(w, old, v1, say)
    const start = await factsOf(w, oldTypes, roles)
    if (requests.length) say('note', `先に知らせること: 入れ替えると、承認待ち ${requests.length} 件（この見本の会社で）は全部お願いし直しになります。使っている会社では、入れ替える前に承認待ちを片付けてください`)
    else say('note', '承認待ちは確かめていません（承認をお願いする手順が、前の版で通るケースにありません）')

    say('head', `新しい版（${v2}）にする`)
    const writes = await writesOut(w)
    await change(v2)
    if (requests.length) check(`承認待ち ${requests.length} 件が、入れ替えても残っている`, await goneOf(w, requests))
    check('記録の状態・欄・つながり、見られる人、役割、会社の設定が変わらない', changes(start, await factsOf(w, oldTypes, roles)))
    if (requests.length) {
      const wrong: string[] = []
      for (const { step, id, may } of requests) {
        if (!may.length) { wrong.push(`${nameOf(step)}: 承認できる人がいません`); continue }
        const r = await approve(w, id, may[0])
        if (r.status !== 409 || r.code !== 'APPROVAL_STALE') wrong.push(`${nameOf(step)}: お願いし直しになるはずが HTTP ${r.status} ${r.code ?? ''}`)
      }
      if (await writesOut(w) !== writes) wrong.push('外へ書き込みが出ました')
      check(`前からの承認待ち ${requests.length} 件は、承認しても外に出ずお願いし直しになる`, wrong)

      const again: string[] = []
      for (const { step, may } of requests) {
        const made = await ask(w, step, v2)
        if (typeof made === 'string') { again.push(made); continue }
        if (JSON.stringify(made.may) !== JSON.stringify(may)) again.push(`${nameOf(step)}: 承認できる人が変わりました（前 ${may.join('、')} / 今 ${made.may.join('、') || 'だれもいない'}）`)
        const r = made.may[0] ? await approve(w, made.id, made.may[0]) : { status: 0, code: '承認できる人がいません' }
        if (r.status !== 200) again.push(`${nameOf(step)}: お願いし直しても承認できません（HTTP ${r.status} ${r.code ?? ''}）`)
      }
      check('お願いし直せば、前と同じ人が承認できる', again)
    }
    check(`前からのやり方（ケース ${old.length} 件）が ${v2} でも通る`, await lostWays(w, old, v2, () => change(v2)))

    say('head', `前の版（${v1}）に戻す`)
    const allTypes = Object.keys(after.types)
    /** Go back, and what the company had just before must be there. */
    const goBack = async () => {
      const used = await factsOf(w, allTypes, roles)
      await change(v1)
      return changes(used, await factsOf(w, allTypes, roles))
    }
    await w.reset()
    const requestsBack = await askAll(w, old, v1, say)
    await change(v2)
    check('記録・見られる人・役割・会社の設定が、戻しても変わらない', await goBack())
    if (requestsBack.length) {
      const gone = await goneOf(w, requestsBack)
      const moved = gone.length ? gone : await otherApprovers(w, requestsBack)
      check('入れ替える前からの承認待ちが残り、承認できる人も戻して同じ', moved)
    }
    // The new version's own cases make its records, each in a fresh company; one that fails made none to speak of.
    for (const c of newOnly) {
      await w.reset()
      await change(v2)
      const failure = await failureOf(w, c, v2)
      check(`${c.file} を ${v2} で行ったあとの記録が、戻しても変わらない`, failure ? [`${v2} でも通らないケースです: ${failure}`] : await goBack())
    }
    check(`前からのやり方（ケース ${old.length} 件）が、戻したあとの ${v1} でも通る`, await lostWays(w, old, v1, async () => { await change(v2); await change(v1) }))
    say('note', '戻しても型の定義は新しい版のままです（本体の決まり）。だから、前からの操作に必須の引数を足すと、戻しても直りません')
  } finally { await w.close() }
  const outside = w.refusedOutside()
  check('この PC の外へつなごうとしていない', outside)
  return good()
}
