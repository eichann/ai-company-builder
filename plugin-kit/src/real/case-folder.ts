/**
 * A folder of acceptance cases checked as a whole (`acb-kit cases`, and before `acb-kit test`): each file's form,
 * an approved case whose steps changed since its newest approval, and — against `base`, a git commit of the same
 * repository (the PR's base) — approvals rewritten or an approved case removed. A base that cannot be read is a
 * problem, never a silent pass.
 */
import { execFileSync } from 'node:child_process'
import { basename, dirname } from 'node:path'
import { baseProblems, parseCase, type AcceptanceCase } from './cases'
import { readCases } from './run-cases'

export interface FolderCheck {
  /** Cases that may run (approved or proposed). */
  cases: AcceptanceCase[]
  /** Per file, what stops it. */
  problems: Array<{ file: string; name: string | null; problems: string[] }>
}

const git = (dir: string, args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

export function checkCaseFolder(dir: string, base: string | null): FolderCheck {
  const out: FolderCheck = { cases: [], problems: [] }
  // git runs in the folder above: the cases' folder may be gone on this branch (every case removed).
  const parent = dirname(dir)
  const rel = `./${basename(dir)}/`
  const stop = (problem: string) => { out.problems.push({ file: '(base)', name: null, problems: [problem] }); return out }
  const atBase = new Map<string, AcceptanceCase | null>()
  if (base) {
    try { git(parent, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]) } catch {
      return stop(`比べる元（${base}）を読めません。取ってきてからもう一度（fetch-depth: 0）`)
    }
    // The base's case files (none when the folder did not exist there); a git failure is a problem, never "none".
    let names: string[]
    try { names = git(parent, ['ls-tree', '-z', '--name-only', base, '--', rel]).split('\0').filter(n => n.endsWith('.yaml')).map(n => n.split('/').pop() ?? n) } catch {
      return stop(`比べる元（${base}）のケースの一覧を読めません`)
    }
    for (const name of names) {
      let text: string
      try { text = git(parent, ['show', `${base}:${rel}${name}`]) } catch { return stop(`比べる元（${base}）の ${name} を読めません`) }
      const p = parseCase(name, text)
      atBase.set(name, p.ok ? p.value : null)
    }
  }
  const read = readCases(dir)
  for (const { file, parsed } of read) {
    if (!parsed.ok) { out.problems.push({ file, name: null, problems: parsed.problems }); continue }
    const c = parsed.value
    const problems = baseProblems(atBase.get(file) ?? null, c)
    if (c.approval === 'changed') problems.push(`承認のあとで中身が変わっています（手順・期待する結果・例・見本の会社のどれか）。承認し直した人を approved に足してください（fingerprint: "${c.fingerprint}"）`)
    if (problems.length) out.problems.push({ file, name: c.name, problems })
    else out.cases.push(c)
  }
  for (const [name, was] of atBase) {
    if (read.some(r => r.file === name)) continue
    const problems = baseProblems(was, null)
    if (problems.length) out.problems.push({ file: name, name: was?.name ?? null, problems })
  }
  return out
}
