/**
 * `acb-kit core-test --before <core checkout in production> <plugin version>`: may this core (the kit's own checkout,
 * the candidate) be released under a plugin people use now? The plugin stays; the core changes.
 *
 * A made-up company is built on the core in production, with requests waiting for approval and an AI step begun, then
 * the candidate starts on the same data. It must take the plugin's version, keep what people have, let the waiting
 * requests be approved, run the cases that held before, and answer the calls released apps send. One way to go on is
 * checked for work that was under way: a person takes an AI step over with the type's own action.
 *
 * Nothing here says that going back to the older core works: the candidate has already changed the data.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkFolder } from '../checker'
import { VIA_READING, viaOf, type PluginManifest, type TypeDefinition } from '../contract'
import type { AcceptanceCase } from './cases'
import { approve, askAll, changes, factsOf, goneOf, holding, lostWays, nameOf, otherApprovers, reporter, type Say } from './company-use'
import { CORE } from './processes'
import { writesOut } from './run-cases'
import { startRealWorld, type RealWorld } from './world'

export interface CoreTestOptions {
  pluginDir: string
  fixturePath: string
  cases: AcceptanceCase[]
  /** The core in production (a checkout with its packages installed). */
  beforeCore: string
  /** The candidate (default: the kit's own checkout). */
  afterCore?: string
  /** Commits released apps were built from. */
  apps: string[]
  say: Say
}

interface Begun { person: string; recordId: string; type: string; state: string; run: { id: string; generation: number } }

/** Begin every AI step whose turn it is, as each member's app does. */
async function beginSteps(w: RealWorld): Promise<Begun[]> {
  const api = `/api/companies/${w.companyId}`
  const begun = new Map<string, Begun>()
  for (const person of Object.keys(w.userIds)) {
    const r = await w.as(person)('GET', `${api}/me/plugin-step-turns`)
    if (r.status !== 200) throw new Error(`AI の番の一覧を読めません（HTTP ${r.status}）`)
    for (const t of r.data.turns as Array<{ pluginId: string; step: string; recordId: string }>) {
      if (t.pluginId !== w.pluginId || begun.has(t.recordId)) continue
      const claim = await w.as(person)('POST', `${api}/ai-run-claims`, { recordId: t.recordId, step: `${t.pluginId}__${t.step}`, deviceId: 'acb-kit-core-test', conversationId: `core-test-${begun.size + 1}` })
      if (claim.status !== 201) continue
      const { record } = (await w.as(person)('GET', `${api}/records/item/${t.recordId}`)).data
      begun.set(t.recordId, { person, recordId: t.recordId, type: record.type, state: record.state, run: claim.data.run })
    }
  }
  return [...begun.values()]
}

/** The actions a person may take on the app's own screen to move a record out of a state (no argument needed). */
export function takeovers(type: TypeDefinition | undefined, state: string): string[] {
  return Object.entries(type?.actions ?? {}).filter(([, a]) =>
    a.to !== null && a.to !== state && (a.from === null || a.from.includes(state)) && Object.keys(a.args).length === 0
    && a.who.some(x => x !== 'ai') && viaOf(a).some(v => VIA_READING[v].from === 'core')).map(([name]) => name)
}

/** Work under way when the core changed goes on: the AI's run is still its member's, and a person can take the record over. */
async function goOn(w: RealWorld, b: Begun, types: Record<string, TypeDefinition>): Promise<string[]> {
  const api = `/api/companies/${w.companyId}`
  const renewed = await w.as(b.person)('POST', `${api}/ai-runs/${b.run.id}/renew`, { generation: b.run.generation })
  const problems = renewed.status === 200 ? [] : [`${b.type} の AI の手順を続けられません（HTTP ${renewed.status} ${renewed.body?.code ?? ''}）`]
  const refusals: string[] = []
  for (const action of takeovers(types[b.type], b.state)) {
    for (const person of Object.keys(w.userIds)) {
      const now = await w.as(person)('GET', `${api}/records/item/${b.recordId}`)
      if (now.status !== 200) continue
      const r = await w.as(person)('POST', `${api}/records/item/${b.recordId}/actions/${action}`, { expectedVersion: now.data.record.version, note: 'AI から引き取る（キットの確かめ）' })
      if (r.status === 200) return problems
      refusals.push(`${person} の ${action}: HTTP ${r.status} ${r.body?.code ?? ''}`)
    }
  }
  return [...problems, `${b.type} の「${b.state}」を、人が引き取れません（${refusals.join(' / ') || 'そのための人の操作が型にありません'}）`]
}

/** The kit as it was when an app was released: its cases' runner sends the calls of that time. */
async function runnerAt(commit: string, dir: string): Promise<{ run: typeof import('./run-cases').runCase; knows: (c: AcceptanceCase) => boolean }> {
  const tar = execFileSync('git', ['archive', '--format=tar', commit, 'plugin-kit/package.json', 'plugin-kit/src', 'shared/package.json', 'shared/core', 'shared/types', 'client/package.json', 'client/shared'], { cwd: CORE, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] })
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: tar })
  const at = (file: string) => import(pathToFileURL(join(dir, 'plugin-kit', 'src', 'real', file)).href)
  // Read again by that kit's own reader: a step or a key it does not know would be left out of the call, not refused.
  const { parseCase } = await at('cases.ts') as typeof import('./cases')
  const textOf = (c: AcceptanceCase) => `name: ${JSON.stringify(c.name)}\nkind: ${c.kind}\nsteps:\n${c.steps.map(s => `  - ${JSON.stringify(s.raw)}\n`).join('')}`
  return { run: (await at('run-cases.ts')).runCase, knows: c => parseCase(c.file, textOf(c)).ok }
}

async function releasedApps(w: RealWorld, o: CoreTestOptions, afterCore: string, cases: AcceptanceCase[], version: string, check: (name: string, problems: string[]) => void): Promise<void> {
  for (const commit of o.apps) {
    const short = commit.slice(0, 9)
    // The core's own comparison of the released contract (a base without one says so).
    let said = ''
    let broken: string[] = []
    try { said = execFileSync(process.execPath, [join(afterCore, 'shared', 'guardrails', 'operations-contract.mjs'), '--base', commit], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } catch (err) {
      broken = String((err as { stderr?: string }).stderr ?? err).trim().split('\n').map(l => l.replace(/^::error[^:]*::/, ''))
    }
    if (/has none yet/.test(said)) o.say('note', `アプリ ${short}: その時の本体には画面の操作の約束の表がないので、表では比べていません`)
    else check(`アプリ ${short} が使う画面の操作が、約束の表のとおり残っている`, broken)

    const dir = mkdtempSync(join(tmpdir(), 'acb-kit-app-'))
    try {
      const old = await runnerAt(commit, dir)
      const known = cases.filter(old.knows)
      const lost: string[] = []
      for (const c of known) {
        await w.reset()
        await w.moveCore(afterCore)
        const r = await old.run(w, c, version)
        if (r.failure) lost.push(`${c.file} 手順 ${r.failure.step}: 期待 ${JSON.stringify(r.failure.expected)} / 実際 ${JSON.stringify(r.failure.got)} ${r.failure.body}`)
      }
      check(`アプリ ${short} の時のキットの送り方で、ケース ${known.length} 件が通る`, known.length ? lost : ['その時の送り方で動かせるケースが1件もありません（確かめられていません）'])
      if (known.length < cases.length) o.say('note', `アプリ ${short} の時のキットが知らない手順があるので、その送り方で確かめていないケース: ${cases.filter(c => !old.knows(c)).map(c => c.file).join('、')}`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

/** True when this plugin goes on working on the candidate. */
export async function coreTest(o: CoreTestOptions): Promise<boolean> {
  const { say } = o
  const { good, check } = reporter(say)
  const afterCore = o.afterCore ?? CORE

  say('head', '候補の本体の決まりで、包みを読む')
  const pkg = checkFolder(o.pluginDir)
  check(`${pkg.pkg.folderName} を候補の本体が受け取る`, pkg.findings.filter(f => f.severity === 'error').map(f => `${f.where}: ${f.message}`))
  if (!good() || !pkg.manifest) return false
  const manifest: PluginManifest = pkg.manifest
  const types = Object.keys(pkg.types)
  const roles = Object.keys(manifest.roles)

  const w = await startRealWorld({ pluginDir: o.pluginDir, fixturePath: o.fixturePath, core: o.beforeCore })
  try {
    say('head', '今の本体で使う')
    const { old } = await holding(w, o.cases, manifest.version, '今の本体で通らないケース（比べられません）', say)
    check(`今の本体で通るケース ${old.length} 件`, old.length ? [] : ['1件もありません。いまの使い方を acceptance に書いてください'])
    // What this core already refuses is no loss of the candidate's: each step is taken over here first, then put back.
    const cannot = new Set<string>()
    for (const b of await beginSteps(w)) {
      const problems = await goOn(w, b, pkg.types)
      if (problems.length) { cannot.add(b.recordId); say('note', `今の本体でも続けられないので比べない AI の手順: ${problems.join('、')}`) }
    }
    await w.reset()
    const requests = await askAll(w, old, manifest.version, say)
    const begun = (await beginSteps(w)).filter(b => !cannot.has(b.recordId))
    say('note', `途中の仕事: 承認待ち ${requests.length} 件、始めた AI の手順 ${begun.length} 件${requests.length && begun.length ? '' : '（0件のものは確かめていません）'}`)
    const start = await factsOf(w, types, roles)

    const writes = await writesOut(w)

    say('head', '同じデータのまま、候補の本体にする')
    try { await w.moveCore(afterCore) } catch (err) {
      check('候補の本体が起動し、プラグインの版を棚から受け取る', [err instanceof Error ? err.message : String(err)])
      return false
    }
    check('候補の本体が起動し、プラグインの版を棚から受け取る', [])
    check('記録の状態・欄・つながり、見られる人、役割、会社の設定が変わらない', changes(start, await factsOf(w, types, roles)))
    check('入れ替えただけでは、外に何も書かない', await writesOut(w) === writes ? [] : ['承認していないのに、外への書き込みが出ました'])
    if (requests.length) {
      const stuck = [...await goneOf(w, requests), ...await otherApprovers(w, requests)]
      for (const { step, id, may } of stuck.length ? [] : requests) {
        const r = may[0] ? await approve(w, id, may[0]) : { status: 0, code: '承認できる人がいません' }
        if (r.status !== 200) stuck.push(`${nameOf(step)}: 承認できません（HTTP ${r.status} ${r.code ?? ''}）`)
      }
      const sent = await writesOut(w) - writes
      if (!stuck.length && w.hasOutside && sent !== requests.length) stuck.push(`外への書き込みが ${requests.length} 回のはずが ${sent} 回でした`)
      check(`前からの承認待ち ${requests.length} 件を、同じ人がそのまま承認でき、1回ずつ外に出る`, stuck)
    }
    if (begun.length) {
      const stopped: string[] = []
      for (const b of begun) stopped.push(...await goOn(w, b, pkg.types))
      check(`途中だった AI の手順 ${begun.length} 件が続き、人が引き取って進めることもできる`, stopped)
    }
    check(`前からのやり方（ケース ${old.length} 件）が候補の本体でも通る`, await lostWays(w, old, manifest.version, () => w.moveCore(afterCore)))

    if (o.apps.length) say('head', '配ったアプリの時の送り方で呼ぶ')
    else say('note', '配ったアプリの送り方は確かめていません（--apps で、アプリを作ったコミットを渡します）')
    await releasedApps(w, o, afterCore, old, manifest.version, check)
  } finally { await w.close() }
  check('この PC の外へつなごうとしていない', w.refusedOutside())
  return good()
}
