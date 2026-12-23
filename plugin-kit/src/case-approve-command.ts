/**
 * `acb-kit cases approve <version folder>`: the cases not approved yet (提案, or changed since their approval) are run on
 * a test company first, then shown on a local page for a person to approve with one press (case-approve-page.ts); the
 * approvals are written into the case files (real/case-approve.ts), what was marked wrong into `.notes/`.
 */
import { execFileSync, spawn } from 'node:child_process'
import { platform } from 'node:os'
import { APPROVE_PAGE_MINUTES, serveApprovePage, type ShownCase } from './case-approve-page'
import { approveCases, approverNameProblem, keepNotes } from './real/case-approve'
import { readCases, runCases } from './real/run-cases'
import { startRealWorld } from './real/world'
import type { AcceptanceCase } from './real/cases'

/** The day in Japan (what `on:` says). */
const todayInJapan = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)

/** The browser of this machine opened at `url`, the address never printed. False when it cannot be. */
function openBrowser(url: string): Promise<boolean> {
  const [cmd, args] = platform() === 'darwin' ? ['open', [url]] : platform() === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]]
  return new Promise(resolve => {
    try {
      const p = spawn(cmd, args as string[], { stdio: 'ignore', detached: true })
      p.once('error', () => resolve(false))
      p.once('exit', code => resolve(code === 0))
      p.unref()
    } catch { resolve(false) }
  })
}

const gitName = (): string => { try { return execFileSync('git', ['config', 'user.name'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' } }

export async function casesApproveCommand(versionDir: string, casesDir: string, data: string, manifestVersion: string): Promise<number> {
  // A person approves, at their own screen: never a CI job, and never the AI that wrote the cases (it gets no address).
  if (process.env.CI) { console.error('✗ ケースを認めるのは人です。CI では動きません。'); return 2 }
  const waiting: AcceptanceCase[] = []
  for (const { file, parsed } of readCases(casesDir)) {
    if (!parsed.ok) { console.log(`✗ ${file}: ${parsed.problems.join(' / ')}（直してから認めます）`); continue }
    if (parsed.value.approval !== 'approved') waiting.push(parsed.value)
  }
  if (waiting.length === 0) { console.log('認めるのを待っているケースはありません。'); return 0 }
  console.log(`テスト会社でケース ${waiting.length} 件を動かしています（認めてもらう前に、そのとおり動くかを確かめます）…`)
  const w = await startRealWorld({ pluginDir: versionDir, fixturePath: data })
  let shown: ShownCase[]
  try {
    const results = await runCases(w, waiting, manifestVersion)
    shown = results.map(r => ({
      c: r.case, pass: r.pass,
      failure: r.failure ? `手順 ${r.failure.step}: 期待 ${JSON.stringify(r.failure.expected)} / 実際 ${JSON.stringify(r.failure.got)}` : null,
    }))
  } finally { await w.close() }
  if (w.refusedOutside().length) { console.error(`✗ 外へつなごうとして止められました: ${w.refusedOutside().join(', ')}`); return 1 }
  const on = todayInJapan()
  const page = await serveApprovePage(shown, gitName(), a => (a.ok.length > 0 ? approverNameProblem(a.by) : null))
  if (!(await openBrowser(page.url))) {
    page.close()
    console.error('✗ ブラウザを開けませんでした。この PC の画面の前で、もう一度コマンドを実行してください。')
    return 1
  }
  console.log(`ブラウザに、認めるページを開きました（${APPROVE_PAGE_MINUTES} 分で閉じます）。押すのは人です。`)
  const got = await page.opened
  if ('stopped' in got) { console.log(`${APPROVE_PAGE_MINUTES} 分たったので閉じました。何も書いていません。`); return 1 }
  const { answer } = got
  const results = approveCases(casesDir, answer.ok, answer.by, on)
  for (const r of results) console.log(r.ok ? `○ 認めました ${r.file}` : `✗ 認めていません ${r.file}: ${r.why}`)
  const notes = keepNotes(casesDir, on, answer.by || '（名前なし）', answer.wrong.map(x => ({ c: shown.find(s => s.c.file === x.file)!.c, note: x.note })))
  if (notes) console.log(`違うと言われた ${answer.wrong.length} 件は、${notes} に書きました（AI が直すときに読みます）。`)
  const failed = shown.filter(s => !s.pass).length
  if (failed) console.log(`テスト会社で動かなかった ${failed} 件は、直してからもう一度です。`)
  return results.some(r => !r.ok) ? 1 : 0
}
