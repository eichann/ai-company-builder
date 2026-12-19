/**
 * acb-kit: the FDE's commands for a business plugin.
 *
 *   acb-kit create <id> [--label 名前] [--dir .]      a new plugin <id>@0.1.0 and <id>.sample.json from the sample
 *   acb-kit check <version folder> [--data f] [--json] [--strict] [--github] [--waivers f]
 *                                                    (warnings accepted in writing: acb-kit.waivers.json, waivers.ts)
 *   acb-kit preview <version folder> --data f [--serve] [--port n]
 *   acb-kit preview <version folder> --real [--data f] [--home d]
 *                                                    a disposable test company on the core's real server (src/real/)
 *   acb-kit test <version folder> [--cases dir] [--data f] [--base ref]
 *                                                    the acceptance cases (acceptance/*.yaml) against a test company
 *   acb-kit cases [--cases dir] [--base ref]          only the cases' form and approvals (no server)
 *   acb-kit real reset [--home d]                      back to the test company's start (a few seconds)
 *   acb-kit real call <person> <METHOD> <path> [json] [--home d]   a request as that person ({company}, {record:<id>} …)
 *   acb-kit real sink <METHOD> <path> [json] [--home d]            the practice outside service (/__fake/faults, /__fake/requests)
 *   acb-kit test-ui <version folder> --data f [--specs dir]
 *   acb-kit sync-parts <version folder>                copy the kit's screen parts into ui/ again
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFolder, type Finding } from './checker'
import { createPlugin, syncParts } from './create'
import { loadPlugin } from './load'
import { renderPreview } from './preview'
import { startPreviewServer } from './preview-server'
import { baseProblems, parseCase, type AcceptanceCase } from './real/cases'
import { controlCall, openControl } from './real/control'
import { readCases, runCases } from './real/run-cases'
import { startRealWorld, WORLD_MARK } from './real/world'
import { WAIVERS_FILE, applyWaiverFile, waiversPathFor, type Waived } from './waivers'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv: string[]): { pos: string[]; flags: Record<string, string | true> } {
  const pos: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { pos.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--') && ['base', 'cases', 'data', 'dir', 'home', 'label', 'port', 'specs', 'waivers'].includes(key)) { flags[key] = next; i++ } else flags[key] = true
  }
  return { pos, flags }
}

/**
 * The sample beside the folder when `--data` is not given: the version's own (`<id>@<version>.sample.json`, kept with
 * a released version so it keeps passing after the current sample moves on), else the current one (`<id>.sample.json`).
 */
function dataFor(dir: string, given: string | true | undefined): string | null {
  if (typeof given === 'string') return given
  const folder = dir.replace(/\/+$/, '').split('/').pop() ?? ''
  const id = folder.split('@')[0]
  for (const name of [`${folder}.sample.json`, `${id}.sample.json`]) {
    const beside = join(dirname(resolve(dir)), name)
    if (existsSync(beside)) return beside
  }
  return null
}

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

/**
 * The cases' form and approvals: each file parsed; an approved case whose steps changed since (no new approval) and,
 * against `base` (a git ref), approvals rewritten or an approved case removed are problems. Prints one line per case.
 */
function checkCases(dir: string, base: string | null): { cases: AcceptanceCase[]; failed: number } {
  const read = readCases(dir)
  const cases: AcceptanceCase[] = []
  let failed = 0
  const fromBase = (file: string): AcceptanceCase | null => {
    if (!base) return null
    try {
      const text = execFileSync('git', ['show', `${base}:./${file}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      const p = parseCase(file, text)
      return p.ok ? p.value : null
    } catch { return null }
  }
  for (const { file, parsed } of read) {
    if (!parsed.ok) { failed++; console.log(`✗ ${file}: 書き方\n${parsed.problems.map(p => `    ${p}`).join('\n')}`); continue }
    const c = parsed.value
    const problems = baseProblems(fromBase(file), c)
    if (c.approval === 'changed') problems.push(`承認のあとで手順か期待する結果が変わっています。承認し直した人を approved に足してください（fingerprint: "${c.fingerprint}"）`)
    if (problems.length) { failed++; console.log(`✗ ${file}: ${c.name}\n${problems.map(p => `    ${p}`).join('\n')}`); continue }
    cases.push(c)
  }
  if (base) {
    // An approved case the base has and this branch removed.
    let listed: string[] = []
    try { listed = execFileSync('git', ['ls-tree', '--name-only', `${base}`, './'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(n => n.endsWith('.yaml')) } catch { listed = [] }
    for (const f of listed.map(n => n.split('/').pop() ?? n)) {
      if (read.some(r => r.file === f)) continue
      const problems = baseProblems(fromBase(f), null)
      if (problems.length) { failed++; console.log(`✗ ${f}: ${problems.join(' ')}`) }
    }
  }
  return { cases, failed }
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
  console.log('テスト会社を作っています（本物のサーバー・練習用のつなぎ先。外には出ません）…')
  const w = await startRealWorld({ pluginDir: dir, fixturePath: data, home, log: l => console.log(`  ${l}`) })
  const people = Object.keys(w.userIds)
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
    `  acb-kit real call u-tamura POST /api/companies/{company}/records/query '{"type":"deal"}'`,
    '  acb-kit real reset          （最初の状態に戻す）',
    '止めるときは Ctrl+C（データは消します）',
  ].join('\n'))
  await new Promise<void>(r => { process.once('SIGINT', () => r()); process.once('SIGTERM', () => r()) })
  await control.close()
  await w.close()
  await clearHome(home, true)
  return 0
}

const loadVersion = (dir: string) => /@(\d+\.\d+\.\d+)\/?$/.exec(dir)?.[1] ?? ''

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2)
  const { pos, flags } = parseArgs(rest)
  switch (cmd) {
    case 'create': {
      if (!pos[0]) { console.error('使い方: acb-kit create <id> [--label 名前] [--dir .]'); return 2 }
      const made = createPlugin(pos[0], typeof flags.label === 'string' ? flags.label : pos[0], typeof flags.dir === 'string' ? flags.dir : '.')
      console.log(`作りました: ${made.dir}\n見本の会社: ${made.data}\n次は acb-kit check ${made.dir}`)
      return 0
    }
    case 'check': {
      if (!pos[0]) { console.error('使い方: acb-kit check <版のフォルダ> [--data 見本.json]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      const r = checkFolder(pos[0], data)
      const waiverPath = typeof flags.waivers === 'string' ? flags.waivers : waiversPathFor(pos[0])
      let findings = r.findings
      let waived: Waived[] = []
      if (waiverPath) ({ findings, waived } = applyWaiverFile(waiverPath, r.pkg.folderName, r.findings))
      if (flags.json) { console.log(JSON.stringify({ findings, waived, fingerprint: r.fingerprint }, null, 2)) } else {
        printFindings(pos[0], findings, flags.github === true)
        printWaived(waived, flags.github === true)
        const errors = findings.filter(f => f.severity === 'error').length
        const warnings = findings.filter(f => f.severity === 'warning').length
        console.log(`\n${r.pkg.folderName}: 直すところ ${errors} / 確かめるところ ${warnings}${waived.length ? ` / 理由を書いて通したもの ${waived.length}` : ''}${data ? '' : '（見本データなし: 役割は確かめていません）'}`)
        if (r.fingerprint && r.manifest) console.log(`指紋（fingerprint v2）: ${r.fingerprint}\n運用担当の plugins.lock の行: <このリポジトリ> ${r.manifest.id}@${r.manifest.version} ${r.fingerprint}`)
      }
      const failing = findings.filter(f => f.severity === 'error' || (flags.strict && f.severity === 'warning'))
      return failing.length > 0 ? 1 : 0
    }
    case 'preview': {
      if (!pos[0]) { console.error('使い方: acb-kit preview <版のフォルダ> [--data 見本.json] [--serve]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      if (flags.real) return previewReal(pos[0], data, homeOf(flags.home))
      const loaded = loadPlugin(pos[0], data)
      console.log(renderPreview(loaded.world))
      if (!flags.serve) return 0
      const s = await startPreviewServer(loaded, { port: typeof flags.port === 'string' ? Number(flags.port) : 4590 })
      console.log(`\n画面の下見: ${s.url}/  （止めるときは Ctrl+C）`)
      await new Promise<void>(resolve => process.once('SIGINT', () => resolve()))
      await s.close()
      return 0
    }
    case 'test-ui': {
      if (!pos[0]) { console.error('使い方: acb-kit test-ui <版のフォルダ> [--data 見本.json] [--specs フォルダ]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const cli = createRequire(join(KIT, 'package.json')).resolve('@playwright/test/cli')
      const r = spawnSync(process.execPath, [cli, 'test', '--config', join(KIT, 'ui-test', 'playwright.config.ts')], {
        stdio: 'inherit',
        env: { ...process.env, ACB_KIT_PLUGIN: resolve(pos[0]), ACB_KIT_DATA: resolve(data), ...(typeof flags.specs === 'string' ? { ACB_KIT_SPECS: resolve(flags.specs) } : {}) },
      })
      return r.status ?? 1
    }
    case 'cases': {
      const dir = casesDirOf(undefined, flags.cases ?? 'acceptance')
      const { cases, failed } = checkCases(dir, typeof flags.base === 'string' ? flags.base : null)
      for (const c of cases) console.log(`${c.approval === 'approved' ? '○ 承認済み' : '・ 提案（未承認）'} ${c.file}: ${c.name}${c.approval === 'proposed' ? `\n    承認するときは approved に { by, on, fingerprint: "${c.fingerprint}" } を足す` : ''}`)
      console.log(`\nケース ${cases.length + failed}: 承認済み ${cases.filter(c => c.approval === 'approved').length} / 提案 ${cases.filter(c => c.approval === 'proposed').length} / 直すところ ${failed}`)
      return failed ? 1 : 0
    }
    case 'test': {
      if (!pos[0]) { console.error('使い方: acb-kit test <版のフォルダ> [--cases フォルダ] [--data 見本.json] [--base ref]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const dir = casesDirOf(pos[0], flags.cases)
      const { cases, failed } = checkCases(dir, typeof flags.base === 'string' ? flags.base : null)
      if (cases.length === 0) { console.log(`ケースがありません（${dir}）`); return failed ? 1 : 0 }
      console.log(`テスト会社を作っています（本物のサーバー）… ケース ${cases.length}`)
      const w = await startRealWorld({ pluginDir: pos[0], fixturePath: data })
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
        const outside = w.refusedOutside()
        if (outside.length) { console.log(`✗ 外へつなごうとして止められました: ${outside.join(', ')}`); return 1 }
      } finally { await w.close() }
      const bad = results.filter(r => !r.pass).length
      console.log(`\n合格 ${results.length - bad} / 不合格 ${bad}${failed ? ` / ケースの直すところ ${failed}` : ''}（承認済み ${cases.filter(c => c.approval === 'approved').length}・提案 ${cases.filter(c => c.approval === 'proposed').length}）`)
      return bad || failed ? 1 : 0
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
    case 'sync-parts': {
      if (!pos[0]) { console.error('使い方: acb-kit sync-parts <版のフォルダ>'); return 2 }
      console.log(syncParts(pos[0]).join('\n'))
      return 0
    }
    default:
      console.log('acb-kit create | check | preview [--real] | real | test | cases | test-ui | sync-parts（くわしくは plugin-kit/src/cli.ts の先頭）')
      return cmd ? 2 : 0
  }
}

main().then(code => { process.exitCode = code }, err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1 })
