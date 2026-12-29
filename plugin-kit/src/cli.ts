/**
 * acb-kit: the FDE's commands for a business plugin.
 *
 *   acb-kit create <id> [--kind acb-only|connector] [--label 名前] [--dir .]
 *                                                    a new plugin <id>@0.1.0 and <id>.sample.json from a sample:
 *                                                    acb-only (records in ACB, no connector) or connector (default)
 *   acb-kit connectors [<id>] [--connectors dir] [--skills dir] [--plugins dir] [--json]
 *                                                    what the connectors here can do and cannot, read from their plugin.yaml
 *                                                    (src/connectors.ts); without an id, ACB's own tools for a step too.
 *                                                    The company's browser Skills as well (src/browser-parts.ts); <name>
 *                                                    --before <the Skill's folder as it was> tells whom a change breaks
 *   acb-kit create <id> --with <connector id> [--connectors dir] [--label 名前] [--dir .]
 *                                                    a new plugin on that connector, a copy of it beside
 *   acb-kit try <version folder> [--data f] [--script f] [--out f] [--words-ok]
 *                                                    while making it, after each change (seconds): check --strict, then the
 *                                                    demo's script played once and written (<id>.demo.html)
 *   acb-kit finish <version folder> [the same]        once, when it is made (minutes): try, then every screen test with its
 *                                                    pictures (.acb-kit/shots), then the acceptance cases on a test company
 *   acb-kit check <version folder> [--data f] [--json] [--strict] [--github] [--waivers f]
 *                                                    (warnings accepted in writing: acb-kit.waivers.json, waivers.ts)
 *   acb-kit flow <version folder> [--out f]           the flow as one page a client reads, before any screen is made: who does
 *                                                    what, where it goes back, and what is not decided yet (src/flow.ts;
 *                                                    the types alone are enough)
 *   acb-kit made-up <version folder> --from f,f [--report f] [--out f]
 *                                                    what the AI settled and nobody had said: days, amounts, who reads and
 *                                                    who presses, each looked for in the person's words (src/made-up/)
 *   acb-kit preview <version folder> --data f [--serve] [--port n]
 *   acb-kit preview <version folder> --real [--data f] [--home d]
 *                                                    a disposable test company on the core's real server (src/real/)
 *   acb-kit test <version folder> [--cases dir] [--data f] [--base ref]
 *                                                    the acceptance cases (acceptance/*.yaml) against a test company
 *   acb-kit upgrade-test <old version folder> <new version folder> [--cases dir] [--data f] [--base ref]
 *                                                    a company on the old version is moved to the new one and back:
 *                                                    what its people had must still be there (src/real/upgrade.ts)
 *   acb-kit core-test --before <core checkout> <version folder>... [--apps commit,commit]
 *                                                    may this core be released under these plugins, in use on the core
 *                                                    of --before? The same data moved to this one (src/real/core-test.ts)
 *   acb-kit run-step <step> --record <id> [--plugin <version folder>] [--data f] [--model m] [--minutes n] [--dry]
 *                                                    a step the AI does, run once by your own Claude Code on a test
 *                                                    company (it uses your plan); --dry stops before the AI
 *   … --wait <seconds>                                how long a test company may take to start (preview --real, test,
 *                                                    upgrade-test, core-test, run-step; default 90, or ACB_KIT_WAIT)
 *   acb-kit cases [--cases dir] [--base ref]          only the cases' form and approvals (no server)
 *   acb-kit cases approve <version folder> [--cases dir] [--data f]
 *                                                    a person approves the cases not approved yet, on a local page, after
 *                                                    they ran on a test company (src/case-approve-command.ts; never in CI)
 *   acb-kit compute <version folder> [--cases dir] [--data f]
 *   acb-kit program <version folder> <name> [files…] [--values json] [--out dir]   run a plugin's program on files here
 *                                                    the cases' 業務の関数 steps as function tests (no server; src/compute-cases.ts)
 *   acb-kit inspect --as <person> [--home d] [--json]   what the running test company runs, as that person sees it
 *   acb-kit inspect --server <url> --company <id> [--json]   the same on another server; session cookie in ACB_KIT_COOKIE
 *   acb-kit real reset [--home d]                      back to the test company's start (a few seconds)
 *   acb-kit real call <person> <METHOD> <path> [json] [--home d]   a request as that person ({company}, {record:<id>} …)
 *   acb-kit real sink <METHOD> <path> [json] [--home d]            the practice outside service (/__fake/faults, /__fake/requests)
 *   acb-kit test-ui <version folder> --data f [--specs dir] [--demo script | --no-demo] [--shots dir]
 *                                                    the demo's script (demo/script.yaml) runs too, when there is one (not with --no-demo)
 *   acb-kit look <version folder> [--data f]          another AI looks at the pictures of the screens once, just before people
 *                                                    see them (src/look/look.ts; tells, never stops). finish, export-demo and
 *                                                    go-live end with it (not with --no-look); a picture seen before is not looked at again
 *   acb-kit decided <version folder> [--screen f] [--again id,id] [--propose json]
 *                                                    the FDE settled a screen: counts the rules said again and not, and asks the
 *                                                    FDE once whether a correction holds from now on (src/lessons/; never in CI)
 *   acb-kit rules <version folder> [--stop id | --forget]   what people's corrections taught, with its counts; one stopped; all thrown away
 *   acb-kit export-demo <version folder> [--data f] [--script f] [--out f] [--words-ok] [--no-play]   (plays the script once in Chromium first)
 *                                                    one HTML file a client opens without ACB (src/demo/export.ts)
 *   acb-kit pack <new folder>                         check + export-demo as one program that needs neither this repository nor
 *                                                    a first build (src/packed.ts); its script is not played
 *   acb-kit build-ui <version folder>                  screens written in ui-src/<version folder>/<entry>/page.tsx built into ui/
 *   acb-kit beside <demo.html> <model.html> [--out dir]   two demos pictured step by step side by side (judges nothing)
 *   acb-kit browser replica|try <site folder> [--skill f] [--values f] [--out d] [--words-ok] [--press]
 *                                                    the site sample (見本の画面) of a browser step and one run against it
 *                                                    with the core's rules, nothing sent outside (src/browser/)
 *   acb-kit reference [plugin|mapping|type|case|screen|step|sample|blocks]
 *                                                    every key that may be written, read from the checks (src/reference.ts)
 *   acb-kit go-live <version folder> [browser.yaml...]  what is done, and by whom, before the plugin is used for real
 *                                                    (src/go-live.ts; a list only)
 *   acb-kit ui add <version folder> <part...>         copy a shadcn part the kit has on ACB's tokens (tabs, dialog, popover,
 *                                                    command, calendar) into ui-src/<version>/ui/; the copy is yours (src/ui-build.ts)
 *   acb-kit sync-parts <version folder> [part...] [--replace part] [--rest]
 *                                                    renew the kit's screen parts in ui/ and add the named ones (table);
 *                                                    a part you changed is never written over unless named (src/parts.ts)
 */
import { runProgramCommand } from './programs'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { browserCommand } from './browser/command'
import { checkFolder, type Finding } from './checker'
import { reachLines, stepReach } from './step-reach'
import { goLiveCommand } from './go-live'
import { casesApproveCommand } from './case-approve-command'
import { runComputeSteps } from './compute-cases'
import { DemoRefused, buildDemo, demoMark, demoScriptFor } from './demo/export'
import { demoNotYetFindings, notYetLines } from './demo/not-yet-said'
import { demoRunsFor } from './demo/runs-for'
import { findParts, partChangeLines, partListLines, partSpec, partSpecLines, skillDirOf } from './browser-parts'
import { acbToolLines, acbTools, connectorSpec, findConnectors, listLines, specLines } from './connectors'
import { PLUGIN_KINDS, createPlugin, createPluginWith, type PluginKind } from './create'
import { decidedCommand, rulesCommand, rulesNotes } from './lessons/command'
import { lookCommand } from './look/command'
import { partNames, syncParts } from './parts'
import { loadPlugin, sampleBeside } from './load'
import { PARTS, renderReference, type Part } from './reference'
import { renderPreview } from './preview'
import { startPreviewServer } from './preview-server'
import type { AcceptanceCase } from './real/cases'
import { checkCaseFolder } from './real/case-folder'
import { controlCall, openControl } from './real/control'
import { client } from './real/api'
import { inspectCompany, renderInspect, type InspectReport } from './inspect'
import { runCases } from './real/run-cases'
import type { Mark } from './real/company-use'
import { coreTest } from './real/core-test'
import { upgradeTest } from './real/upgrade'
import { loadFixture } from './real/fixture'
import { runStep } from './real/run-step'
import { claudeCode } from './real/step-ai'
import { setWait } from './real/start-wait'
import { startRealWorld, WORLD_MARK } from './real/world'
import { WAIVERS_FILE, applyWaiverFile, waiversPathFor, type Waived } from './waivers'
import { workCombinationsText } from '../../shared/core/work-combinations'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv: string[]): { pos: string[]; flags: Record<string, string | true> } {
  const pos: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { pos.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--') && ['apps', 'as', 'base', 'before', 'cases', 'company', 'connectors', 'data', 'demo', 'dir', 'from', 'home', 'kind', 'label', 'minutes', 'model', 'again', 'propose', 'screen', 'stop', 'out', 'plugin', 'plugins', 'port', 'record', 'replace', 'report', 'script', 'server', 'shots', 'skill', 'skills', 'specs', 'values', 'wait', 'waivers', 'with'].includes(key)) { flags[key] = next; i++ } else flags[key] = true
  }
  return { pos, flags }
}

/** The sample a command works on: the one given, else the one beside the folder (load.ts). */
const dataFor = (dir: string, given: string | true | undefined): string | null => (typeof given === 'string' ? given : sampleBeside(dir))

const MARK: Record<Finding['severity'], string> = { error: '✗ 直す', warning: '! 確かめる', info: '・ 参考' }

function printFindings(dir: string, findings: Finding[], github: boolean): void {
  for (const sev of ['error', 'warning', 'info'] as const) {
    for (const f of findings.filter(x => x.severity === sev)) {
      console.log(`${MARK[sev]} [${f.rule}] ${f.where}\n    ${f.message}`)
      if (github && sev !== 'info') {
        const file = f.rule === 'waiver' ? WAIVERS_FILE
          : /^(?:plugin\.yaml|types\/|steps\/|ui\/)/.test(f.where) ? `${dir.replace(/\/+$/, '')}/${f.where.split(/[: ]/)[0]}` : dir
        console.log(`::${sev === 'error' ? 'error' : 'warning'} file=${file},title=acb-kit ${f.rule}::${f.message.replace(/\n/g, ' ')}`)
      }
    }
  }
}

/** Waived warnings stay visible on every run, with the reason written for them. */
function printWaived(waived: Waived[], github: boolean): void {
  for (const { finding: f, reason } of waived) {
    console.log(`○ 理由を書いて通す [${f.rule}] ${f.where}\n    ${f.message}\n    理由: ${reason}`)
    if (github) console.log(`::notice title=acb-kit ${f.rule}（理由を書いて通す）::${f.where}: ${reason.replace(/\n/g, ' ')}`)
  }
}

/** The cases' form and approvals (case-folder.ts), one line per stopped file. */
function checkCases(dir: string, base: string | null): { cases: AcceptanceCase[]; failed: number } {
  const r = checkCaseFolder(dir, base)
  for (const p of r.problems) console.log(`✗ ${p.file}${p.name ? `: ${p.name}` : ''}\n${p.problems.map(x => `    ${x}`).join('\n')}`)
  return { cases: r.cases, failed: r.problems.length }
}

const casesDirOf = (versionDir: string | undefined, given: string | true | undefined) =>
  typeof given === 'string' ? resolve(given) : join(dirname(resolve(versionDir ?? '.')), 'acceptance')

/** Where a test company lives between commands (default: .acb-kit/real in the current folder). */
const homeOf = (given: string | true | undefined) => resolve(typeof given === 'string' ? given : join('.acb-kit', 'real'))

/**
 * Empty a test company's folder before use or after: only one that does not exist, is empty, or holds the kit's mark
 * (`WORLD_MARK`, written when the kit made it) — and never while its test company still answers (another
 * `preview --real` on the same folder). Never the home folder, the current folder or one above it.
 */
async function clearHome(home: string, own = false): Promise<void> {
  if (!existsSync(home)) return
  const above = (a: string, b: string) => b === a || b.startsWith(a.endsWith(sep) ? a : a + sep)
  if (above(home, process.cwd()) || above(home, homedir())) throw new Error(`${home} は消せません（テスト会社の置き場には新しいフォルダを選んでください）`)
  if (readdirSync(home).length > 0 && !existsSync(join(home, WORLD_MARK))) throw new Error(`${home} はテスト会社の置き場ではありません（中身を消さないため止めました）`)
  // The mark names the process that made the folder: while it runs (starting, or serving), the folder is its.
  const pid = Number(existsSync(join(home, WORLD_MARK)) ? readFileSync(join(home, WORLD_MARK), 'utf8').trim() : NaN)
  const alive = Number.isInteger(pid) && pid > 0 && pid !== process.pid && (() => { try { process.kill(pid, 0); return true } catch { return false } })()
  if (!own && alive) throw new Error(`${home} のテスト会社は動いています（止めてから、または --home で別のフォルダを選んでください）`)
  rmSync(home, { recursive: true, force: true })
}

async function previewReal(dir: string, data: string, home: string): Promise<number> {
  await clearHome(home)
  console.log('テスト会社を作っています（本物のサーバー。つなぎ先を使うなら練習用のつなぎ先。外には出ません）…')
  const w = await startRealWorld({ pluginDir: dir, fixturePath: data, home, log: l => console.log(`  ${l}`) })
  const people = Object.keys(w.userIds)
  const firstType = loadFixture(data).data.records[0]?.type ?? 'deal'
  let control: Awaited<ReturnType<typeof openControl>>
  try { control = await openControl(w, people) } catch (err) { await w.close(); await clearHome(home, true); throw err }
  console.log([
    '',
    `テスト会社: ${w.base}  （サインインは ${join(home, 'secrets', 'accounts.json')}）`,
    `人: ${people.join(', ')}`,
    `記録: ${Object.keys(w.recordIds).join(', ')}`,
    ...w.notes.map(n => `・ ${n}`),
    '',
    '別の端末から:',
    `  acb-kit real call ${people.find(p => p !== 'kit-owner') ?? 'kit-owner'} POST /api/companies/{company}/records/query '${JSON.stringify({ type: firstType })}'`,
    ...(w.hasOutside ? [] : ['  （つなぎ先を使わないプラグインなので、練習用のつなぎ先 real sink はありません）']),
    '  acb-kit real reset          （最初の状態に戻す）',
    '止めるときは Ctrl+C（データは消します）',
  ].join('\n'))
  await new Promise<void>(r => { process.once('SIGINT', () => r()); process.once('SIGTERM', () => r()) })
  await control.close()
  await w.close()
  await clearHome(home, true)
  return 0
}

/** Stopped by a signal, exit as usual: the test company's processes go with this one (processes.ts). */
const stopOnSignal = () => { process.once('SIGINT', () => process.exit(130)); process.once('SIGTERM', () => process.exit(143)) }

const SAY: Record<Mark, string> = { ok: '○ ', bad: '✗ ', note: '・ ', head: '\n--- ' }
const say = (mark: Mark, text: string) => console.log(SAY[mark] + text)

const loadVersion = (dir: string) => /@(\d+\.\d+\.\d+)\/?$/.exec(dir)?.[1] ?? ''

/** Where `finish` leaves the pictures. */
const SHOTS = join('.acb-kit', 'shots')

/** `try`: what is quick enough to ask after every change. The demo's name has no version, so it is written over, not piled up. */
async function tryOnce(dir: string, flags: Record<string, string | true>): Promise<number> {
  const given = (names: string[]) => names.flatMap(n => (flags[n] === undefined ? [] : flags[n] === true ? [`--${n}`] : [`--${n}`, flags[n] as string]))
  const checked = await run(['check', dir, '--strict', ...given(['data', 'waivers'])])
  if (checked !== 0) return checked
  if (typeof flags.script !== 'string' && !demoScriptFor(dir, existsSync)) {
    console.log('\nデモの台本（demo/script.yaml）がまだないので、画面は確かめていません')
    return 0
  }
  const id = resolve(dir).split(sep).pop()!.split('@')[0]
  return run(['export-demo', dir, ...given(['data', 'script', 'words-ok']), '--no-look', '--out', typeof flags.out === 'string' ? flags.out : `${id}.demo.html`])
}

/** `finish`: `try` first (a minute is not spent on what it already refuses), then both slow ones, so one run tells everything. */
async function finish(dir: string, flags: Record<string, string | true>): Promise<number> {
  const quick = await tryOnce(dir, flags)
  if (quick !== 0) return quick
  const data = typeof flags.data === 'string' ? ['--data', flags.data] : []
  const demo = typeof flags.script === 'string' ? ['--demo', flags.script] : []
  const specs = join(dirname(resolve(dir)), 'tests', 'ui')
  console.log('\n--- 画面の試験と写真')
  const screens = await run(['test-ui', dir, ...data, ...demo, '--shots', SHOTS, ...(existsSync(specs) ? ['--specs', specs] : [])])
  console.log('\n--- 受け入れのケース（テスト会社）')
  const cases = await run(['test', dir, ...data])
  console.log([
    '', `画面の試験: ${screens === 0 ? '通りました' : '直すところがあります'} / 受け入れのケース: ${cases === 0 ? '落ちた物はありません' : '直すところがあります'}`,
    ...(screens === 0 ? [`写真は ${join(SHOTS, 'index.html')} にあります。グラフの線や、押したあとの画面は、1枚ずつ見てください`] : []),
    ...(screens + cases === 0 ? [] : ['直している間は acb-kit try で確かめ、直し終えたらもう一度 acb-kit finish']),
  ].join('\n'))
  // Last (what took minutes to learn is told by now), and only once the screens work: an AI is not asked about a screen that has to change anyway.
  if (screens + cases === 0) {
    console.log('\n--- 見た目')
    await lookCommand(dir, dataFor(dir, flags.data), { shots: SHOTS, skip: flags['no-look'] === true })
  }
  return screens || cases
}

async function run(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv
  const { pos, flags } = parseArgs(rest)
  // Before anything is started: a wrong ACB_KIT_WAIT too.
  setWait(flags.wait)
  switch (cmd) {
    case 'combinations': { console.log(workCombinationsText()); return 0 }
    case 'connectors': {
      const at = (flag: string | true | undefined) => (typeof flag === 'string' ? flag : null)
      const found = findConnectors(process.cwd(), at(flags.connectors))
      const parts = findParts(process.cwd(), at(flags.skills), at(flags.plugins))
      const one = pos[0] ? found.found.find(c => c.id === pos[0]) : null
      const part = pos[0] ? parts.found.find(p => p.name === pos[0]) : null
      if (one && part) { console.error(`「${pos[0]}」は、連携とブラウザの手順の両方にあります。どちらのことか決められないので、片方の名前を変えてください。`); return 1 }
      if (pos[0] && !one && !part) { console.error(`「${pos[0]}」という連携もブラウザの手順も、見つかりませんでした。`); for (const line of [...listLines(found), '', ...partListLines(parts)]) console.error(line); return 1 }
      if (flags.before !== undefined) {
        if (!part || typeof flags.before !== 'string') { console.error('使い方: acb-kit connectors <ブラウザの手順の名前> --before <前の手順のフォルダ>'); return 2 }
        const change = partChangeLines(part, skillDirOf(flags.before), parts)
        for (const line of change.lines) (change.ok ? console.log : console.error)(line)
        return change.ok ? 0 : 1
      }
      if (part) { const spec = partSpec(part, parts); console.log(flags.json ? JSON.stringify(spec, null, 2) : partSpecLines(spec).join('\n')); return 0 }
      if (flags.json) console.log(JSON.stringify(one ? connectorSpec(one.manifest) : { ...found, found: found.found.map(c => ({ dir: c.dir, ...connectorSpec(c.manifest) })), acbTools: acbTools(), browserSkills: { ...parts, found: parts.found.map(p => ({ dir: p.dir, ...partSpec(p, parts) })) } }, null, 2))
      else console.log((one ? specLines(connectorSpec(one.manifest)) : [...listLines(found), '', ...partListLines(parts), '', ...acbToolLines(), '', '道具を組み合わせてできる仕事の例と、今は足りない部品: acb-kit combinations']).join('\n'))
      return 0
    }
    case 'create': {
      if (flags.with !== undefined) {
        if (!pos[0] || typeof flags.with !== 'string' || flags.kind !== undefined) { console.error('使い方: acb-kit create <id> --with <連携の id> [--connectors フォルダ] [--label 名前] [--dir .]（--kind とは一緒に使えません）'); return 2 }
        const found = findConnectors(process.cwd(), typeof flags.connectors === 'string' ? flags.connectors : null)
        const from = found.found.find(c => c.id === flags.with)
        if (!from) { console.error(`「${flags.with}」という連携は見つかりませんでした。`); for (const line of listLines(found)) console.error(line); return 1 }
        const made = createPluginWith(pos[0], typeof flags.label === 'string' ? flags.label : pos[0], typeof flags.dir === 'string' ? flags.dir : '.', from)
        console.log(`作りました: ${made.dir}\n見本の会社: ${made.data}\n連携: ${made.connector}（${from.manifest.label}）`)
        for (const line of made.next) console.log(line)
        console.log(`この連携でできる事とできない事: acb-kit connectors ${from.id}\n次は acb-kit try ${made.dir}`)
        return 0
      }
      const kind = flags.kind === undefined ? 'connector' : flags.kind
      if (!pos[0] || typeof kind !== 'string' || !(PLUGIN_KINDS as readonly string[]).includes(kind)) {
        console.error('使い方: acb-kit create <id> [--kind acb-only|connector] [--label 名前] [--dir .]\n  acb-only: ACB の中だけ（つなぎ先なし）  connector: つなぎ先を使う（見本の法人営業。既定）')
        return 2
      }
      const made = createPlugin(pos[0], typeof flags.label === 'string' ? flags.label : pos[0], typeof flags.dir === 'string' ? flags.dir : '.', kind as PluginKind)
      console.log(`作りました: ${made.dir}\n見本の会社: ${made.data}\n次は acb-kit try ${made.dir}`)
      // The one moment before anything is written: an AI that skipped the sheet is told here.
      console.log('型を書き換える前に、仕事の流れの1枚（きっかけ → AI が終わらせる → 人が確かめる）を、頼んだ人に見せてください。まだなら、先に見せます')
      return 0
    }
    case 'try':
    case 'finish': {
      if (cmd === 'finish') stopOnSignal()
      if (!pos[0]) { console.error(`使い方: acb-kit ${cmd} <版のフォルダ> [--data 見本.json] [--script 台本.yaml] [--out デモ.html] [--words-ok]`); return 2 }
      if (cmd === 'finish') return finish(pos[0], flags)
      const tried = await tryOnce(pos[0], flags)
      // Here, where whoever makes a screen looks after every change: known without having been told to ask.
      for (const l of rulesNotes(pos[0])) console.log(l)
      return tried
    }
    case 'check': {
      if (!pos[0]) { console.error('使い方: acb-kit check <版のフォルダ> [--data 見本.json]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      const r = checkFolder(pos[0], data)
      // Screens written with the kit's parts: the source's own rules, and whether ui/ is what it builds into.
      for (const p of await (await import('./ui-build')).uiBuildFindings(pos[0])) r.findings.push({ rule: p.severity ? 'ui-class' : 'ui-build', severity: p.severity ?? 'error', where: p.where, message: p.message })
      r.findings.push(...demoNotYetFindings(pos[0], data))
      const waiverPath = typeof flags.waivers === 'string' ? flags.waivers : waiversPathFor(pos[0])
      let findings = r.findings
      let waived: Waived[] = []
      if (waiverPath) ({ findings, waived } = applyWaiverFile(waiverPath, r.pkg.folderName, r.findings))
      const reach = stepReach(r, data)
      if (flags.json) { console.log(JSON.stringify({ findings, waived, fingerprint: r.fingerprint, reach }, null, 2)) } else {
        printFindings(pos[0], findings, flags.github === true)
        printWaived(waived, flags.github === true)
        const errors = findings.filter(f => f.severity === 'error').length
        const warnings = findings.filter(f => f.severity === 'warning').length
        console.log(`\n${r.pkg.folderName}: 直すところ ${errors} / 確かめるところ ${warnings}${waived.length ? ` / 理由を書いて通したもの ${waived.length}` : ''}${data ? '' : '（見本データなし: 役割は確かめていません）'}`)
        if (r.fingerprint && r.manifest) console.log(`指紋（fingerprint v2）: ${r.fingerprint}\n運用担当の plugins.lock の行: <このリポジトリ> ${r.manifest.id}@${r.manifest.version} ${r.fingerprint}`)
        for (const l of reachLines(reach)) console.log(l)
      }
      const failing = findings.filter(f => f.severity === 'error' || (flags.strict && f.severity === 'warning'))
      return failing.length > 0 ? 1 : 0
    }
    case 'flow': {
      if (!pos[0]) { console.error('使い方: acb-kit flow <版のフォルダ> [--out 流れ.html]'); return 2 }
      const { FlowRefused, flowLines, flowPage, readFlow } = await import('./flow')
      try {
        const flow = readFlow(pos[0])
        const out = typeof flags.out === 'string' ? flags.out : `${resolve(pos[0]).split(sep).pop()!.replace('@', '-')}.flow.html`
        mkdirSync(dirname(resolve(out)), { recursive: true })
        writeFileSync(out, flowPage(flow))
        console.log(`流れの図を書き出しました: ${out}（開くだけで見られます）`)
        for (const line of flowLines(flow)) console.log(line)
        return 0
      } catch (err) {
        if (err instanceof FlowRefused) { console.error(err.message); return 1 }
        throw err
      }
    }
    case 'made-up': {
      if (!pos[0] || typeof flags.from !== 'string' || flags.report === true || flags.out === true) { console.error('使い方: acb-kit made-up <版のフォルダ> --from 依頼の文.md,仕事の説明.json [--report 渡す報告.md] [--out ページ.html]'); return 2 }
      const { madeUpCommand } = await import('./made-up/command')
      return madeUpCommand(pos[0], flags.from.split(',').map(f => f.trim()).filter(Boolean), flags.report as string | undefined, flags.out as string | undefined)
    }
    case 'preview': {
      if (!pos[0]) { console.error('使い方: acb-kit preview <版のフォルダ> [--data 見本.json] [--serve]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      if (flags.real) return previewReal(pos[0], data, homeOf(flags.home))
      const loaded = loadPlugin(pos[0], data)
      console.log(renderPreview(loaded.world))
      if (!flags.serve) return 0
      const s = await startPreviewServer(loaded, { port: typeof flags.port === 'string' ? Number(flags.port) : 4590, runs: demoRunsFor(pos[0], loaded) })
      console.log(`\n画面の下見: ${s.url}/  （止めるときは Ctrl+C）`)
      await new Promise<void>(resolve => process.once('SIGINT', () => resolve()))
      await s.close()
      return 0
    }
    case 'test-ui': {
      if (!pos[0]) { console.error('使い方: acb-kit test-ui <版のフォルダ> [--data 見本.json] [--specs フォルダ] [--shots 写真を残すフォルダ] [--no-demo]'); return 2 }
      if ('shots' in flags && typeof flags.shots !== 'string') { console.error('--shots のあとに、写真を残すフォルダを書いてください'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      if (flags['no-demo'] && flags.demo) { console.error('--demo と --no-demo は一緒に使えません'); return 2 }
      const found = typeof flags.demo === 'string' ? flags.demo : demoScriptFor(pos[0], existsSync)
      if (found && flags['no-demo']) console.log(`デモの台本は動かしません（--no-demo）: ${found}`)
      const demo = flags['no-demo'] ? null : found
      if (demo) console.log(`デモの台本も画面のテストとして動かします: ${demo}`)
      // A page whose own files are missing never shows: said now, not after each test waits for it to time out.
      const missing = checkFolder(pos[0], data).findings.filter(f => f.rule === 'ui-file')
      if (missing.length) { for (const f of missing) console.error(`・ ${f.where}\n    ${f.message}`); return 1 }
      const cli = createRequire(join(KIT, 'package.json')).resolve('@playwright/test/cli')
      const r = spawnSync(process.execPath, [cli, 'test', '--config', join(KIT, 'ui-test', 'playwright.config.ts')], {
        stdio: 'inherit',
        // Only what this call asks for: run from inside a screen test, it must not take on that run's own specs (it would run itself).
        env: {
          ...process.env, ACB_KIT_PLUGIN: resolve(pos[0]), ACB_KIT_DATA: resolve(data),
          ACB_KIT_SPECS: typeof flags.specs === 'string' ? resolve(flags.specs) : '',
          ACB_KIT_SHOTS: typeof flags.shots === 'string' ? resolve(flags.shots) : '',
          ACB_KIT_DEMO: demo ? resolve(demo) : '',
        },
      })
      return r.status ?? 1
    }
    case 'compute': {
      if (!pos[0]) { console.error('使い方: acb-kit compute <版のフォルダ> [--cases フォルダ] [--data 見本.json]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const { cases, failed } = checkCases(casesDirOf(pos[0], flags.cases), null)
      const results = await runComputeSteps(loadPlugin(pos[0], data), cases)
      for (const r of results) console.log(`${r.made ? '－' : r.pass ? '○' : '✗'} ${r.case} の ${r.step} 番目${r.made ? `: 動かしていません。前の手順で save した物（${r.made.join('、')}）を使うので、acb-kit test で確かめてください` : ''}${r.problems.map(p => `\n    ${p}`).join('')}`)
      const notRun = results.filter(r => r.made).length
      const bad = results.filter(r => !r.pass && !r.made).length
      console.log(`\n業務の関数の手順 ${results.length}: 合っている ${results.length - bad - notRun} / 違う ${bad}${notRun ? ` / 動かしていない ${notRun}` : ''}`)
      return bad || failed ? 1 : 0
    }
    case 'program': {
      if (!pos[0] || !pos[1]) { console.error('使い方: acb-kit program <版のフォルダ> <プログラム名> [ファイル…] [--values \'{"title":"…"}\'] [--out フォルダ]'); return 2 }
      return runProgramCommand(pos[0], pos[1], pos.slice(2), flags.values, flags.out)
    }
    case 'export-demo': {
      if (!pos[0]) { console.error('使い方: acb-kit export-demo <版のフォルダ> [--data 見本.json] [--script 台本.yaml] [--out デモ.html] [--words-ok] [--no-play] [--no-look]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const script = typeof flags.script === 'string' ? flags.script : demoScriptFor(pos[0], existsSync)
      if (!script) { console.error('デモの台本がありません: demo/script.yaml を書くか、--script で渡してください'); return 2 }
      const folder = resolve(pos[0]).split(sep).pop()!
      const out = typeof flags.out === 'string' ? flags.out : `${folder.replace('@', '-')}.demo.html`
      let html: string
      let notYet: string[][] = []
      try {
        html = await buildDemo({ dir: pos[0], data, script, wordsOk: flags['words-ok'] === true })
        if (flags['no-play']) console.log('台本は通していません（--no-play）。人に見せる前に、一度開いて［次へ］で最後まで進めてください')
        else {
          const problems = await (await import('./demo/play')).playDemo(html, undefined, bySteps => { notYet = bySteps })
          if (problems.length) throw new DemoRefused(problems)
          // Written again with what the trial saw, so the guide marks those steps from when they are entered.
          if (notYet.some(w => w.length)) html = await buildDemo({ dir: pos[0], data, script, wordsOk: flags['words-ok'] === true, notYet })
          console.log('台本を最初から最後まで一度通しました（アプリの HTML の表示と同じ決まりで）')
        }
        mkdirSync(dirname(resolve(out)), { recursive: true })
        writeFileSync(out, html)
      } catch (err) {
        if (err instanceof DemoRefused) { console.error(err.message); return 1 }
        throw err
      }
      console.log(`デモを書き出しました: ${out}（中身の指紋 ${demoMark(html)?.demo.slice(0, 12)}）\nブラウザでも、アプリの HTML の表示でも、開くだけで動きます（どこにもつながりません）。台本: ${script}`)
      for (const line of notYetLines(notYet, { dir: pos[0], data, script })) console.log(line)
      await lookCommand(pos[0], data, { script, skip: flags['no-look'] === true })
      return 0
    }
    case 'ui': {
      const { addParts, CATALOG } = await import('./ui-build')
      if (pos[0] !== 'add' || !pos[1]) { console.error(`使い方: acb-kit ui add <版のフォルダ> <部品（${Object.keys(CATALOG).join(' / ')}）…>`); return 2 }
      const r = addParts(pos[1], pos.slice(2))
      if (r.problems.length) { for (const p of r.problems) console.error(`・ ${p.message}`); return 1 }
      console.log(r.written.length ? `写しました（ここからはあなたの物です。自由に直せます）: ${r.written.join('・')}` : 'どれも、もう写してあります（写した物は上書きしません）')
      return 0
    }
    case 'beside': {
      if (!pos[0] || !pos[1]) { console.error('使い方: acb-kit beside <新しいデモ.html> <見本のデモ.html> [--out 写真のフォルダ]'); return 2 }
      for (const f of pos.slice(0, 2)) if (!existsSync(f)) { console.error(`デモのファイル「${f}」がありません`); return 2 }
      const out = typeof flags.out === 'string' ? flags.out : '.acb-kit/beside'
      try {
        const r = await (await import('./demo/beside')).besideDemos(pos[0], pos[1], out)
        console.log(`手順ごとに並べた写真を ${r.rows.length} 段残しました: ${r.index}\n良し悪しは判定していません。見劣りする所を目で挙げて、直してから人に見せてください`)
        if (r.problems.length) { console.error(r.problems.join('\n')); return 1 }
      } catch (err) { console.error((err as Error).message); return 1 }
      return 0
    }
    case 'pack': {
      if (!pos[0]) { console.error('使い方: acb-kit pack <新しいフォルダ>'); return 2 }
      console.log(`固めました: ${await (await import('./pack')).pack(pos[0])}`)
      return 0
    }
    case 'build-ui': {
      if (!pos[0]) { console.error('使い方: acb-kit build-ui <版のフォルダ>'); return 2 }
      const r = await (await import('./ui-build')).writeUi(pos[0])
      if (r.problems.length) { for (const p of r.problems) console.error(`・ ${p.where}\n    ${p.message}`); return 1 }
      for (const n of r.notices ?? []) console.log(`! ${n.where}\n    ${n.message}`)
      console.log(`画面を組み立てました: ${r.written.join('・')}\n画面のソース（ui-src）と、組み立てた ui/ の両方を残してください（check が、同じかを確かめます）`)
      return 0
    }
    case 'cases': {
      if (pos[0] === 'approve') {
        stopOnSignal()
        if (!pos[1]) { console.error('使い方: acb-kit cases approve <版のフォルダ> [--cases フォルダ] [--data 見本.json]'); return 2 }
        const data = dataFor(pos[1], flags.data)
        if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
        return casesApproveCommand(pos[1], casesDirOf(pos[1], flags.cases), data, loadVersion(pos[1]))
      }
      const dir = casesDirOf(undefined, flags.cases ?? 'acceptance')
      const { cases, failed } = checkCases(dir, typeof flags.base === 'string' ? flags.base : null)
      for (const c of cases) console.log(`${c.approval === 'approved' ? '○ 承認済み' : '・ 提案（未承認）'} ${c.file}: ${c.name}${c.approval === 'proposed' ? '\n    人に認めてもらうときは acb-kit cases approve <版のフォルダ>' : ''}`)
      console.log(`\nケース ${cases.length + failed}: 承認済み ${cases.filter(c => c.approval === 'approved').length} / 提案 ${cases.filter(c => c.approval === 'proposed').length} / 直すところ ${failed}`)
      return failed ? 1 : 0
    }
    case 'test': {
      stopOnSignal()
      if (!pos[0]) { console.error('使い方: acb-kit test <版のフォルダ> [--cases フォルダ] [--data 見本.json] [--base ref]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const dir = casesDirOf(pos[0], flags.cases)
      const { cases, failed } = checkCases(dir, typeof flags.base === 'string' ? flags.base : null)
      if (cases.length === 0) { console.log(`ケースがありません（${dir}）`); return failed ? 1 : 0 }
      console.log(`テスト会社を作っています（本物のサーバー）… ケース ${cases.length}`)
      const w = await startRealWorld({ pluginDir: pos[0], fixturePath: data })
      for (const n of w.notes) console.log(`・ ${n}`)
      let results
      try {
        results = await runCases(w, cases, loadVersion(pos[0]), r => {
          const mark = r.pass ? '○ 合格' : '✗ 不合格'
          const tag = r.case.approval === 'approved' ? '' : '（提案・未承認）'
          console.log(`${mark} ${r.case.file}: ${r.case.name}${tag}`)
          if (r.failure) {
            console.log(`    手順 ${r.failure.step}: 期待 ${JSON.stringify(r.failure.expected)} / 実際 ${JSON.stringify(r.failure.got)}`)
            if (r.failure.body) console.log(`    答え: ${r.failure.body}`)
          }
        })
      } finally { await w.close() }
      // After the close: every line the server wrote, to its end, is read.
      const outside = w.refusedOutside()
      if (outside.length) { console.log(`✗ 外へつなごうとして止められました: ${outside.join(', ')}`); return 1 }
      const bad = results.filter(r => !r.pass).length
      console.log(`\n合格 ${results.length - bad} / 不合格 ${bad}${failed ? ` / ケースの直すところ ${failed}` : ''}（承認済み ${cases.filter(c => c.approval === 'approved').length}・提案 ${cases.filter(c => c.approval === 'proposed').length}）`)
      return bad || failed ? 1 : 0
    }
    case 'upgrade-test': {
      stopOnSignal()
      if (!pos[0] || !pos[1]) { console.error('使い方: acb-kit upgrade-test <前の版のフォルダ> <新しい版のフォルダ> [--cases フォルダ] [--data 前の版の見本.json] [--base ref]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const { cases, failed } = checkCases(casesDirOf(pos[0], flags.cases), typeof flags.base === 'string' ? flags.base : null)
      const good = await upgradeTest({ beforeDir: pos[0], afterDir: pos[1], fixturePath: data, cases, say })
      console.log(good ? '\n前の版で使っていたものは、入れ替えても戻しても無事です' : '\n無事ではないところがあります（✗ の行）')
      return good && !failed ? 0 : 1
    }
    case 'core-test': {
      stopOnSignal()
      if (typeof flags.before !== 'string' || pos.length === 0) { console.error('使い方: acb-kit core-test --before <今の本番の本体のチェックアウト> <版のフォルダ>… [--apps アプリを作ったコミット,…]（候補の本体のチェックアウトから走らせます）'); return 2 }
      const apps = typeof flags.apps === 'string' ? flags.apps.split(',').filter(Boolean) : []
      const bad: string[] = []
      const untried: string[] = []
      for (const dir of pos) {
        const name = resolve(dir).split(sep).pop()!
        console.log(`\n===== ${name}`)
        // One that cannot be tried is a stop too: never "the others passed".
        try {
          const data = dataFor(dir, undefined)
          if (!data) throw new Error('見本の会社（<id>.sample.json）がありません')
          const { cases, failed } = checkCases(casesDirOf(dir, undefined), null)
          if (!await coreTest({ pluginDir: dir, fixturePath: data, cases, beforeCore: flags.before, apps, say }) || failed) bad.push(name)
        } catch (err) {
          say('bad', err instanceof Error ? err.message : String(err))
          untried.push(name)
        }
      }
      if (bad.length) console.log(`\nこの本体は出せません。✗ のあるプラグイン: ${bad.join(', ')}`)
      if (untried.length) console.log(`\n最後まで確かめられなかったので、まだ出せません: ${untried.join(', ')}（上の ✗ の理由を直して、もう一度。PC が混んでいる時は、すいてから）`)
      if (bad.length + untried.length) return 1
      console.log(`\n確かめた ${pos.length} 件は、この本体でも動きます`)
      return 0
    }
    case 'run-step': {
      stopOnSignal()
      const minutes = flags.minutes === undefined ? 10 : Number(flags.minutes)
      const here = readdirSync('.').filter(d => existsSync(join(d, 'plugin.yaml')))
      const dir = typeof flags.plugin === 'string' ? flags.plugin : here.length === 1 ? here[0] : null
      if (!pos[0] || typeof flags.record !== 'string' || !dir || !(minutes > 0)) {
        console.error('使い方: acb-kit run-step <手順> --record <見本の記録の id> [--plugin <版のフォルダ>] [--data 見本.json] [--model モデル] [--minutes 10] [--dry]\n  版のフォルダは、いまのフォルダに1つだけある時は省けます。--dry は AI を動かさず、渡す文と道具だけを出します。')
        return 2
      }
      const data = dataFor(dir, flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const good = await runStep({ pluginDir: dir, fixturePath: data, step: pos[0], record: flags.record, ai: flags.dry ? null : claudeCode, model: typeof flags.model === 'string' ? flags.model : undefined, minutes, say })
      if (!flags.dry) console.log(good ? '\n手順は最後まで進みました。中身がよいかは、上の答えと変わった記録を読んで決めてください' : '\n✗ の行を直してください')
      return good ? 0 : 1
    }
    case 'inspect': {
      let report: InspectReport
      if (typeof flags.server === 'string') {
        const cookie = process.env.ACB_KIT_COOKIE
        if (typeof flags.company !== 'string' || !cookie) { console.error('使い方: ACB_KIT_COOKIE=<サインインの cookie> acb-kit inspect --server <URL> --company <会社の id>'); return 2 }
        report = await inspectCompany(client(flags.server.replace(/\/+$/, ''), { cookie, token: '', userId: '' }), flags.company)
      } else {
        if (typeof flags.as !== 'string') { console.error('使い方: acb-kit inspect --as <人> [--home フォルダ]（preview --real で動いているテスト会社）'); return 2 }
        report = await controlCall(homeOf(flags.home), '/inspect', { as: flags.as }) as InspectReport
        if ((report as unknown as { error?: string }).error) { console.error((report as unknown as { error: string }).error); return 1 }
      }
      console.log(flags.json ? JSON.stringify(report, null, 2) : renderInspect(report))
      return 0
    }
    case 'real': {
      const home = homeOf(flags.home)
      const parse = (t: string | undefined) => (t === undefined ? undefined : JSON.parse(t))
      let out: unknown
      if (pos[0] === 'reset') out = await controlCall(home, '/reset', {})
      else if (pos[0] === 'call' && pos[3]) out = await controlCall(home, '/call', { as: pos[1], method: pos[2], path: pos[3], body: parse(pos[4]) })
      else if (pos[0] === 'sink' && pos[2]) out = await controlCall(home, '/sink', { method: pos[1], path: pos[2], body: parse(pos[3]) })
      else { console.error('使い方: acb-kit real reset | call <人> <METHOD> <path> [json] | sink <METHOD> <path> [json]  [--home フォルダ]'); return 2 }
      console.log(JSON.stringify(out, null, 2))
      return 0
    }
    case 'reference': {
      const part = pos[0]
      if (part !== undefined && !Object.prototype.hasOwnProperty.call(PARTS, part)) { console.error(`使い方: acb-kit reference [${Object.keys(PARTS).join('|')}]`); return 2 }
      const parts = part === undefined ? Object.keys(PARTS) as Part[] : [part as Part]
      console.log(parts.map(renderReference).join('\n\n\n'))
      return 0
    }
    case 'look': {
      if (!pos[0]) { console.error('使い方: acb-kit look <版のフォルダ> [--data 見本.json]'); return 2 }
      await lookCommand(pos[0], dataFor(pos[0], flags.data))
      return 0
    }
    case 'decided': {
      stopOnSignal()
      // A flag without its value is a slip, not 「なし」: what is counted once cannot be counted again.
      if (!pos[0] || ['screen', 'again', 'propose'].some(f => flags[f] === true)) { console.error('使い方: acb-kit decided <版のフォルダ> [--screen ui/index.html] [--again 番号,番号] [--propose \'[{"text":"決まりの文","kind":"words"}]\'] [--data 見本.json]'); return 2 }
      const given = (name: string) => (typeof flags[name] === 'string' ? flags[name] as string : undefined)
      return decidedCommand(pos[0], dataFor(pos[0], flags.data), { screen: given('screen'), again: given('again'), propose: given('propose') })
    }
    case 'rules': {
      if (!pos[0] || flags.stop === true) { console.error('使い方: acb-kit rules <版のフォルダ> [--stop 番号 | --forget]'); return 2 }
      return rulesCommand(pos[0], { stop: flags.stop as string | undefined, forget: flags.forget === true })
    }
    case 'go-live': {
      const listed = goLiveCommand(pos)
      if (listed === 0) await lookCommand(pos[0], dataFor(pos[0], undefined), { skip: flags['no-look'] === true })
      return listed
    }
    case 'sync-parts': {
      if (!pos[0] || flags.replace === true) { console.error(`使い方: acb-kit sync-parts <版のフォルダ> [足す部品（${partNames().join(' / ')}）] [--replace 部品] [--rest]`); return 2 }
      const r = syncParts(pos[0], { add: pos.slice(1), replace: typeof flags.replace === 'string' ? flags.replace.split(',') : [], rest: flags.rest === true })
      for (const p of r.problems) console.error(`✗ ${p}`)
      for (const f of r.written) console.log(f)
      if (r.changed.length) console.log(`書き換えてあるので、そのままにしました: ${r.changed.join('、')}`)
      if (r.problems.length) return 1
      if (r.changed.length && r.written.length === 0) {
        console.log('ほかの部品も、一緒に動くかを確かめていないので新しくしていません。\n  書き換えた物を残して、ほかだけ新しくする: --rest（そのあと test-ui で画面を確かめてください）\n  キットの物に戻す（書き換えは消えます）: --replace <部品>')
        return flags.rest === true ? 0 : 1
      }
      if (r.written.length === 0) console.log('もう新しくなっています')
      return 0
    }
    case 'browser':
      return browserCommand(pos, flags)
    default:
      console.log('acb-kit combinations | create | try | finish | check | preview [--real] | real | inspect | compute | program | test | upgrade-test | core-test | run-step | cases | test-ui | look | export-demo | beside | build-ui | reference | ui add | sync-parts（くわしくは plugin-kit/src/cli.ts の先頭）')
      return cmd ? 2 : 0
  }
}

run(process.argv.slice(2)).then(code => { process.exitCode = code }, err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1 })
